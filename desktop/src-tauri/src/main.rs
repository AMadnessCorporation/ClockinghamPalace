use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

#[cfg(unix)]
use std::os::unix::process::CommandExt;
#[cfg(windows)]
use std::os::windows::io::AsRawHandle;
#[cfg(windows)]
use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
#[cfg(windows)]
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use tauri::{Emitter, Manager};

mod settings;
mod updater;

use settings::TurnSettings;

const MAX_LOG_CHARS: usize = 32 * 1024;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct TunnelInfo {
    primary: Option<String>,
    backup: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct LaunchInfo {
    table_name: String,
    join_url: Option<String>,
    storyteller_url: Option<String>,
    tunnel: TunnelInfo,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopState {
    running: bool,
    info: Option<LaunchInfo>,
    log: String,
    error: Option<String>,
    translocation: Option<String>,
}

fn close_action(running: bool) -> &'static str {
    if running {
        "ask"
    } else {
        "allow"
    }
}

struct Inner {
    child: Option<Child>,
    stdin: Option<ChildStdin>,
    pid: Option<u32>,
    #[cfg(windows)]
    job: Option<usize>,
}

struct Supervisor {
    inner: Mutex<Inner>,
    log: Arc<Mutex<String>>,
    base_url: Arc<Mutex<Option<String>>>,
    error: Mutex<Option<String>>,
}

impl Supervisor {
    fn new() -> Self {
        Self {
            inner: Mutex::new(Inner {
                child: None,
                stdin: None,
                pid: None,
                #[cfg(windows)]
                job: None,
            }),
            log: Arc::new(Mutex::new(String::new())),
            base_url: Arc::new(Mutex::new(None)),
            error: Mutex::new(None),
        }
    }

    fn host_path() -> PathBuf {
        let exe = std::env::current_exe()
            .unwrap_or_else(|_| PathBuf::from("clockingham-desktop"));
        let mut dir = exe.parent().map(Path::to_path_buf).unwrap_or_default();
        if dir.file_name().is_some_and(|name| name == "deps") {
            if let Some(parent) = dir.parent() {
                dir = parent.to_path_buf();
            }
        }
        dir.join(if cfg!(windows) {
            "clockingham-palace.exe"
        } else {
            "clockingham-palace"
        })
    }

    fn local_base_url(&self) -> Option<String> {
        self.base_url.lock().unwrap().clone()
    }

    fn host_pid(&self) -> Option<u32> {
        self.inner.lock().unwrap().pid
    }

    fn log_text(&self) -> String {
        self.log.lock().unwrap().clone()
    }

    fn error_text(&self) -> Option<String> {
        self.error.lock().unwrap().clone()
    }

    fn is_running(&self) -> bool {
        let mut inner = self.inner.lock().unwrap();
        let exited = match inner.child.as_mut() {
            None => return false,
            Some(child) => match child.try_wait() {
                Ok(Some(status)) => Some(status),
                Ok(None) => None,
                Err(_) => None,
            },
        };
        if let Some(status) = exited {
            let line = match status.code() {
                Some(code) => format!("Host exited (code {code})."),
                None => {
                    #[cfg(unix)]
                    {
                        use std::os::unix::process::ExitStatusExt;
                        match status.signal() {
                            Some(signal) => format!("Host exited (signal {signal})."),
                            None => "Host exited (code unknown).".to_string(),
                        }
                    }
                    #[cfg(not(unix))]
                    {
                        "Host exited (code unknown).".to_string()
                    }
                }
            };
            append_log_line(&self.log, &line);
            inner.child = None;
            inner.stdin = None;
            inner.pid = None;
            #[cfg(windows)]
            if let Some(job) = inner.job.take() {
                unsafe {
                    CloseHandle(job as HANDLE);
                }
            }
            drop(inner);
            *self.base_url.lock().unwrap() = None;
            return false;
        }
        true
    }

    fn spawn(
        &self,
        turn_settings: &TurnSettings,
        name: Option<String>,
    ) -> Result<(), String> {
        if self.is_running() {
            return Ok(());
        }
        let host = Self::host_path();
        if !host.exists() {
            let message = format!("Host executable not found at {}", host.display());
            *self.error.lock().unwrap() = Some(message.clone());
            return Err(message);
        }
        let mut command = Command::new(&host);
        command
            .args(["--port", "0", "--tunnel"])
            .env("CLOCKINGHAM_EXIT_ON_STDIN_CLOSE", "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        settings::apply_host_turn(&mut command, turn_settings);
        if let Some(name) = name.map(|n| n.trim().to_string()).filter(|n| !n.is_empty()) {
            command.arg("--name").arg(&name);
        }
        #[cfg(unix)]
        {
            command.process_group(0);
        }
        let mut child = match command.spawn() {
            Ok(child) => child,
            Err(error) => {
                let message = format!("Could not start host: {error}");
                *self.error.lock().unwrap() = Some(message.clone());
                return Err(message);
            }
        };
        let pid = child.id();
        let stdin = child.stdin.take();
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        #[cfg(windows)]
        let job = unsafe { create_kill_job(&child) };
        {
            let mut inner = self.inner.lock().unwrap();
            inner.child = Some(child);
            inner.stdin = stdin;
            inner.pid = Some(pid);
            #[cfg(windows)]
            {
                inner.job = job;
            }
        }
        *self.base_url.lock().unwrap() = None;
        *self.error.lock().unwrap() = None;
        self.spawn_reader(stdout, true, turn_settings.clone());
        self.spawn_reader(stderr, false, turn_settings.clone());
        Ok(())
    }

    fn spawn_reader<R: Read + Send + 'static>(
        &self,
        stream: Option<R>,
        watch_url: bool,
        turn_settings: TurnSettings,
    ) {
        let Some(stream) = stream else {
            return;
        };
        let log = Arc::clone(&self.log);
        let base_url = Arc::clone(&self.base_url);
        thread::spawn(move || {
            let mut reader = BufReader::new(stream);
            let mut buf = Vec::new();
            loop {
                buf.clear();
                match reader.read_until(b'\n', &mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {}
                }
                let line = String::from_utf8_lossy(&buf);
                let trimmed = line.trim_end_matches(|c| c == '\r' || c == '\n');
                if watch_url {
                    if let Some(url) = parse_local_url(trimmed) {
                        *base_url.lock().unwrap() = Some(url);
                    }
                }
                let redacted = settings::redact_text(trimmed, &turn_settings);
                append_log_line(&log, &redacted);
            }
        });
    }

    fn stop(&self) -> Option<i32> {
        let (child, _pid, stdin) = {
            let mut inner = self.inner.lock().unwrap();
            (
                inner.child.take(),
                inner.pid.take(),
                inner.stdin.take(),
            )
        };
        #[cfg(windows)]
        let job = self.inner.lock().unwrap().job.take();
        drop(stdin);
        let Some(mut child) = child else {
            return None;
        };
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut code = None;
        loop {
            match child.try_wait() {
                Ok(Some(status)) => {
                    code = status.code();
                    break;
                }
                Ok(None) => {
                    if Instant::now() >= deadline {
                        break;
                    }
                    thread::sleep(Duration::from_millis(50));
                }
                Err(_) => break,
            }
        }
        if code.is_none() {
            #[cfg(unix)]
            if let Some(pid) = _pid {
                unsafe {
                    libc::killpg(pid as i32, libc::SIGKILL);
                }
            }
            #[cfg(windows)]
            if let Some(job) = job {
                unsafe {
                    TerminateJobObject(job as HANDLE, 1);
                }
            } else {
                let _ = child.kill();
            }
            if let Ok(status) = child.wait() {
                code = status.code();
            }
        }
        #[cfg(windows)]
        if let Some(job) = job {
            unsafe {
                CloseHandle(job as HANDLE);
            }
        }
        *self.base_url.lock().unwrap() = None;
        code
    }
}

impl Drop for Supervisor {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(windows)]
unsafe fn create_kill_job(child: &Child) -> Option<usize> {
    let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
    if job.is_null() {
        return None;
    }
    let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
    info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    let size = std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32;
    if SetInformationJobObject(
        job,
        JobObjectExtendedLimitInformation,
        &info as *const _ as *const std::ffi::c_void,
        size,
    ) == 0
    {
        CloseHandle(job);
        return None;
    }
    if AssignProcessToJobObject(job, child.as_raw_handle() as HANDLE) == 0 {
        CloseHandle(job);
        return None;
    }
    Some(job as usize)
}

fn append_log_line(log: &Mutex<String>, line: &str) {
    let mut text = log.lock().unwrap();
    text.push_str(line);
    text.push('\n');
    if text.len() > MAX_LOG_CHARS {
        let cut = text.len() - MAX_LOG_CHARS;
        let mut index = cut;
        while index < text.len() && !text.is_char_boundary(index) {
            index += 1;
        }
        text.drain(..index);
    }
}

fn parse_local_url(line: &str) -> Option<String> {
    let trimmed = line.trim();
    let rest = trimmed.strip_prefix("http://127.0.0.1:")?;
    if rest.is_empty() || !rest.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    Some(trimmed.to_string())
}

fn get_launch(base_url: &str) -> Option<LaunchInfo> {
    let host = base_url
        .trim()
        .trim_end_matches('/')
        .strip_prefix("http://")?;
    let addr: SocketAddr = host.parse().ok()?;
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_millis(300)).ok()?;
    stream
        .set_read_timeout(Some(Duration::from_millis(300)))
        .ok()?;
    stream
        .set_write_timeout(Some(Duration::from_millis(300)))
        .ok()?;
    let request =
        format!("GET /api/launch HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n");
    stream.write_all(request.as_bytes()).ok()?;
    let mut response = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(count) => response.extend_from_slice(&chunk[..count]),
            Err(_) => break,
        }
    }
    let split = response.windows(4).position(|window| window == b"\r\n\r\n")?;
    let head = String::from_utf8_lossy(&response[..split]);
    if !head.lines().next()?.contains(" 200 ") {
        return None;
    }
    serde_json::from_slice(&response[split + 4..]).ok()
}

#[cfg(debug_assertions)]
fn run_fake_tunnel(args: &[String]) {
    let primary = args.iter().any(|arg| arg == "--url");
    let (file, url) = if primary {
        ("primary.pid", "https://fake-primary.trycloudflare.com")
    } else {
        ("backup.pid", "https://fake-backup.lhr.life")
    };
    if let Ok(dir) = std::env::var("CLOCKINGHAM_FAKE_TUNNEL_DIR") {
        let path = Path::new(&dir).join(file);
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let _ = std::fs::write(path, std::process::id().to_string());
    }
    println!("{url}");
    let _ = std::io::stdout().flush();
    loop {
        thread::sleep(Duration::from_secs(3600));
    }
}

#[cfg(debug_assertions)]
fn run_probe(name: Option<String>) {
    let supervisor = Supervisor::new();
    if let Err(error) = supervisor.spawn(&TurnSettings::default(), name) {
        eprintln!("{error}");
        std::process::exit(1);
    }
    let host_pid = supervisor.host_pid().unwrap_or(0);
    let deadline = Instant::now() + Duration::from_secs(20);
    let mut host_url = String::new();
    let launch = loop {
        if let Some(url) = supervisor.local_base_url() {
            host_url = url;
            if let Some(info) = get_launch(&host_url) {
                if info.join_url.is_some()
                    && info.storyteller_url.is_some()
                    && info.tunnel.primary.is_some()
                    && info.tunnel.backup.is_some()
                {
                    break Some(info);
                }
            }
        }
        if Instant::now() > deadline {
            eprintln!("probe: timed out waiting for the host launch info");
            break None;
        }
        thread::sleep(Duration::from_millis(50));
    };
    let Some(launch) = launch else {
        supervisor.stop();
        std::process::exit(1);
    };
    let message = serde_json::json!({
        "hostPid": host_pid,
        "hostUrl": host_url,
        "launch": launch,
        "closeAction": close_action(true),
    });
    println!("{message}");
    let _ = std::io::stdout().flush();

    let stdin = std::io::stdin();
    let mut line = String::new();
    loop {
        line.clear();
        match stdin.lock().read_line(&mut line) {
            Ok(0) | Err(_) => break,
            Ok(_) => {
                if line.trim() == "stop" {
                    break;
                }
            }
        }
    }
    let exit_code = supervisor.stop();
    let stopped = serde_json::json!({
        "stopped": true,
        "exitCode": exit_code,
        "closeAction": close_action(false),
    });
    println!("{stopped}");
    let _ = std::io::stdout().flush();
    std::process::exit(0);
}

#[cfg(debug_assertions)]
fn run_fake_host(args: Vec<String>, out: &str) {
    if let Ok(value) = std::env::var("CLOCKINGHAM_FAKE_HOST_EXIT") {
        if let Some(signal) = value.strip_prefix("signal:") {
            #[cfg(unix)]
            match signal.parse::<i32>() {
                Ok(signal) => {
                    unsafe {
                        libc::kill(libc::getpid(), signal);
                    }
                    thread::sleep(Duration::from_millis(100));
                }
                Err(_) => {
                    eprintln!("Invalid CLOCKINGHAM_FAKE_HOST_EXIT: {value}");
                    std::process::exit(1);
                }
            }
            #[cfg(not(unix))]
            {
                let _ = signal;
                eprintln!("Invalid CLOCKINGHAM_FAKE_HOST_EXIT: {value}");
                std::process::exit(1);
            }
        } else if let Ok(code) = value.parse::<i32>() {
            std::process::exit(code);
        } else {
            eprintln!("Invalid CLOCKINGHAM_FAKE_HOST_EXIT: {value}");
            std::process::exit(1);
        }
    }
    let env_value = |key: &str| std::env::var(key).ok();
    let record = serde_json::json!({
        "args": &args,
        "env": {
            "TURN_KEY_ID": env_value("TURN_KEY_ID"),
            "TURN_KEY_API_TOKEN": env_value("TURN_KEY_API_TOKEN"),
            "TURN_URLS": env_value("TURN_URLS"),
            "TURN_USERNAME": env_value("TURN_USERNAME"),
            "TURN_CREDENTIAL": env_value("TURN_CREDENTIAL"),
            "TURN_URL": env_value("TURN_URL"),
        }
    });
    let _ = std::fs::write(out, serde_json::to_string(&record).unwrap_or_default());
    let turn = args.iter().any(|arg| arg == "--turn");
    println!("TURN: {}", if turn { "Cloudflare key" } else { "off" });
    println!(
        "leak TURN_KEY_ID={} TURN_KEY_API_TOKEN={}",
        env_value("TURN_KEY_ID").unwrap_or_default(),
        env_value("TURN_KEY_API_TOKEN").unwrap_or_default()
    );
    println!("Join link: http://127.0.0.1:1/t/fake");
    let _ = std::io::stdout().flush();
    let mut sink = Vec::new();
    let _ = std::io::stdin().read_to_end(&mut sink);
    std::process::exit(0);
}

#[cfg(debug_assertions)]
fn run_turn_probe() {
    let mut error: Option<String> = None;
    if let Ok(raw) = std::env::var("CLOCKINGHAM_TURN_PROBE_SETTINGS") {
        match serde_json::from_str::<TurnSettings>(&raw) {
            Ok(settings) => {
                if let Err(save_error) = settings::save_settings(&settings) {
                    error = Some(save_error);
                }
            }
            Err(_) => error = Some("Could not parse TURN settings".to_string()),
        }
    }
    let loaded = settings::load_settings().unwrap_or_default();
    let supervisor = Supervisor::new();
    if error.is_none() {
        if let Err(spawn_error) = supervisor.spawn(&loaded, None) {
            error = Some(spawn_error);
        }
    }
    if error.is_none() {
        let deadline = Instant::now() + Duration::from_secs(20);
        loop {
            if supervisor.log_text().contains("Join link:") {
                break;
            }
            if !supervisor.is_running() {
                break;
            }
            if Instant::now() > deadline {
                error = Some("Timed out waiting for the host join link".to_string());
                break;
            }
            thread::sleep(Duration::from_millis(50));
        }
    }
    let exit_code = supervisor.stop();
    let _ = settings::clear_settings();
    let log = supervisor.log_text();
    let mut message = serde_json::json!({
        "exitCode": exit_code,
        "log": log,
    });
    if let Some(error) = error {
        message["error"] = serde_json::json!(error);
    }
    println!("{message}");
    let _ = std::io::stdout().flush();
    std::process::exit(0);
}

struct AppState {
    supervisor: Arc<Supervisor>,
    turn_settings: Mutex<TurnSettings>,
}

impl AppState {
    fn snapshot(&self) -> DesktopState {
        let running = self.supervisor.is_running();
        let info = if running {
            self.supervisor
                .local_base_url()
                .and_then(|url| get_launch(&url))
        } else {
            None
        };
        let translocation = std::env::current_exe()
            .ok()
            .and_then(|exe| updater::translocation_message(&exe).map(str::to_string));
        DesktopState {
            running,
            info,
            log: self.supervisor.log_text(),
            error: self.supervisor.error_text(),
            translocation,
        }
    }
}

#[tauri::command]
async fn desktop_state(state: tauri::State<'_, AppState>) -> Result<DesktopState, String> {
    Ok(state.snapshot())
}

#[tauri::command]
async fn start_table(
    state: tauri::State<'_, AppState>,
    name: Option<String>,
) -> Result<(), String> {
    let settings = state.turn_settings.lock().unwrap().clone();
    let supervisor = Arc::clone(&state.supervisor);
    tauri::async_runtime::spawn_blocking(move || supervisor.spawn(&settings, name))
        .await
        .map_err(|error| format!("Could not start host: {error}"))?
}

#[tauri::command]
fn stop_table(state: tauri::State<AppState>) {
    state.supervisor.stop();
}

fn table_name_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|error| error.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    Ok(dir.join("table-name.txt"))
}

#[tauri::command]
fn get_table_name(app: tauri::AppHandle) -> Result<String, String> {
    match std::fs::read_to_string(table_name_path(&app)?) {
        Ok(name) => Ok(name),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(error) => Err(error.to_string()),
    }
}

#[tauri::command]
fn set_table_name(app: tauri::AppHandle, name: String) -> Result<(), String> {
    std::fs::write(table_name_path(&app)?, name).map_err(|error| error.to_string())
}

#[tauri::command]
async fn get_turn_settings(
    state: tauri::State<'_, AppState>,
) -> Result<TurnSettings, String> {
    let loaded = tauri::async_runtime::spawn_blocking(|| settings::load_settings())
        .await
        .map_err(|error| format!("Could not read TURN settings: {error}"))?;
    match loaded {
        Ok(loaded) => {
            *state.turn_settings.lock().unwrap() = loaded.clone();
            Ok(loaded)
        }
        Err(error) => {
            *state.turn_settings.lock().unwrap() = TurnSettings::default();
            Err(format!("Could not read TURN settings: {error}"))
        }
    }
}

#[tauri::command]
async fn save_turn_settings(
    state: tauri::State<'_, AppState>,
    settings: TurnSettings,
) -> Result<(), String> {
    let to_save = settings.clone();
    let saved = tauri::async_runtime::spawn_blocking(move || {
        crate::settings::save_settings(&to_save)
    })
    .await
    .map_err(|error| format!("Could not save TURN settings: {error}"))?;
    saved?;
    *state.turn_settings.lock().unwrap() = settings;
    Ok(())
}

#[tauri::command]
async fn check_for_update(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<Option<updater::UpdateInfo>, String> {
    let updater = updater::updater_from_app(&app)?;
    let running = state.supervisor.is_running();
    updater::check_update(updater, running).await
}

#[tauri::command]
async fn install_update(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    if state.supervisor.is_running() {
        return Err(updater::REFUSAL_MESSAGE.to_string());
    }
    let updater = updater::updater_from_app(&app)?;
    let update = updater
        .check()
        .await
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "No update available.".to_string())?;
    update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(|error| error.to_string())?;
    app.restart();
}

fn run_smoke_update(app: tauri::AppHandle) {
    let result = tauri::async_runtime::block_on(async {
        let updater = updater::updater_from_app(&app)?;
        match updater.check().await.map_err(|error| error.to_string())? {
            Some(update) => {
                update
                    .download_and_install(|_, _| {}, || {})
                    .await
                    .map_err(|error| error.to_string())?;
                Ok::<bool, String>(true)
            }
            None => Ok(false),
        }
    });
    match result {
        Ok(true) => app.restart(),
        Ok(false) => {
            let version = app.package_info().version.to_string();
            if let Ok(path) = std::env::var("CLOCKINGHAM_SMOKE_OUTPUT") {
                if let Err(error) = std::fs::write(&path, &version) {
                    eprintln!("update smoke could not write output: {error}");
                    std::process::exit(1);
                }
            } else {
                println!("{version}");
            }
            std::process::exit(0);
        }
        Err(error) => {
            eprintln!("update smoke failed: {error}");
            std::process::exit(1);
        }
    }
}

#[tauri::command]
fn quit_app(app: tauri::AppHandle, state: tauri::State<AppState>) {
    state.supervisor.stop();
    app.exit(0);
}

fn run_app() {
    let supervisor = Arc::new(Supervisor::new());
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_keyring_store::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(AppState {
            supervisor: Arc::clone(&supervisor),
            turn_settings: Mutex::new(TurnSettings::default()),
        })
        .invoke_handler(tauri::generate_handler![
            desktop_state,
            start_table,
            stop_table,
            check_for_update,
            install_update,
            get_turn_settings,
            save_turn_settings,
            get_table_name,
            set_table_name,
            quit_app
        ])
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let state = window.state::<AppState>();
                if state.supervisor.is_running() {
                    api.prevent_close();
                    let _ = window.emit("close-requested", ());
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building the launch window");
    if std::env::var("CLOCKINGHAM_SMOKE_UPDATE").as_deref() == Ok("1") {
        run_smoke_update(app.handle().clone());
    }
    app.run(|app_handle, event| match event {
        tauri::RunEvent::ExitRequested { api, .. } => {
            let state = app_handle.state::<AppState>();
            if state.supervisor.is_running() {
                api.prevent_exit();
                if let Some(window) = app_handle.get_webview_window("main") {
                    let _ = window.emit("close-requested", ());
                }
            }
        }
        tauri::RunEvent::Exit => {
            let state = app_handle.state::<AppState>();
            state.supervisor.stop();
        }
        _ => {}
    });
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.iter().any(|arg| arg == "--smoke-translocation") {
        let exe = std::env::current_exe().unwrap_or_default();
        match updater::translocation_message(&exe) {
            Some(message) => println!("{message}"),
            None => println!("not translocated"),
        }
        let _ = std::io::stdout().flush();
        std::process::exit(0);
    }
    #[cfg(debug_assertions)]
    {
        if let Ok(out) = std::env::var("CLOCKINGHAM_FAKE_HOST_OUT") {
            if args.iter().any(|arg| arg == "--port") {
                run_fake_host(args, &out);
                return;
            }
        }
        if args.iter().any(|arg| arg == "--turn-probe") {
            run_turn_probe();
            return;
        }
        if args.iter().any(|arg| arg == "--probe") {
            let probe_name = args
                .windows(2)
                .find(|pair| pair[0] == "--probe-name")
                .map(|pair| pair[1].clone());
            run_probe(probe_name);
            return;
        }
        if args.iter().any(|arg| arg == "--url" || arg == "-R") {
            run_fake_tunnel(&args);
            return;
        }
    }
    run_app();
}
