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
use tauri_plugin_dialog::DialogExt;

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

fn library_error(body: &serde_json::Value, status: u16) -> String {
    body.get("error")
        .and_then(|value| value.as_str())
        .map(str::to_string)
        .or_else(|| {
            body.get("message")
                .and_then(|value| value.as_str())
                .map(str::to_string)
        })
        .unwrap_or_else(|| format!("Request failed (HTTP {status})"))
}

fn library_http_call(
    base_url: &str,
    method: &str,
    path: &str,
    body: Option<&serde_json::Value>,
) -> Result<(u16, serde_json::Value), String> {
    let host = base_url
        .trim()
        .trim_end_matches('/')
        .strip_prefix("http://")
        .ok_or_else(|| "Host address is not local.".to_string())?;
    let addr: SocketAddr = host
        .parse()
        .map_err(|_| "Host address is not local.".to_string())?;
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_secs(5))
        .map_err(|error| format!("Could not reach the host: {error}"))?;
    let _ = stream.set_read_timeout(Some(Duration::from_secs(30)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
    let payload = match body {
        Some(value) => serde_json::to_vec(value).map_err(|error| error.to_string())?,
        None => Vec::new(),
    };
    let mut request = format!(
        "{method} {path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n"
    );
    if body.is_some() {
        request.push_str("Content-Type: application/json\r\n");
        request.push_str(&format!("Content-Length: {}\r\n", payload.len()));
    }
    request.push_str("\r\n");
    stream
        .write_all(request.as_bytes())
        .map_err(|error| format!("Could not send the request: {error}"))?;
    if !payload.is_empty() {
        stream
            .write_all(&payload)
            .map_err(|error| format!("Could not send the request: {error}"))?;
    }
    let _ = stream.flush();
    let mut response = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(count) => response.extend_from_slice(&chunk[..count]),
            Err(_) => break,
        }
    }
    let split = response
        .windows(4)
        .position(|window| window == b"\r\n\r\n")
        .ok_or_else(|| "The host gave an incomplete answer.".to_string())?;
    let head = String::from_utf8_lossy(&response[..split]);
    let status = head
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .and_then(|code| code.parse::<u16>().ok())
        .ok_or_else(|| "The host gave an invalid answer.".to_string())?;
    let body = serde_json::from_slice(&response[split + 4..])
        .unwrap_or(serde_json::Value::Null);
    Ok((status, body))
}

fn library_oneshot_call(
    method: &str,
    path: &str,
    body: Option<&serde_json::Value>,
) -> Result<(u16, serde_json::Value), String> {
    let host = Supervisor::host_path();
    if !host.exists() {
        return Err(format!("Host executable not found at {}", host.display()));
    }
    let mut command = Command::new(&host);
    command
        .arg("--library-request")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = command
        .spawn()
        .map_err(|error| format!("Could not start host: {error}"))?;
    let request = serde_json::json!({
        "method": method,
        "path": path,
        "body": body,
    });
    let payload = serde_json::to_vec(&request).map_err(|error| error.to_string())?;
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(&payload);
    }
    let output = child
        .wait_with_output()
        .map_err(|error| format!("Could not run host: {error}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("Host failed: {}", stderr.trim()));
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    let line = stdout
        .lines()
        .rev()
        .map(str::trim)
        .find(|line| line.starts_with('{'))
        .ok_or_else(|| "The host gave no answer.".to_string())?;
    let answer: serde_json::Value =
        serde_json::from_str(line).map_err(|error| error.to_string())?;
    let status = answer
        .get("status")
        .and_then(|value| value.as_u64())
        .unwrap_or(500) as u16;
    let body = answer.get("body").cloned().unwrap_or(serde_json::Value::Null);
    Ok((status, body))
}

fn library_call(
    supervisor: &Supervisor,
    method: &str,
    path: &str,
    body: Option<&serde_json::Value>,
) -> Result<(u16, serde_json::Value), String> {
    match supervisor.local_base_url() {
        Some(base_url) => library_http_call(&base_url, method, path, body),
        None => library_oneshot_call(method, path, body),
    }
}

fn library_list(supervisor: &Supervisor) -> Result<serde_json::Value, String> {
    let (status, body) = library_call(supervisor, "GET", "/api/library", None)?;
    if status == 200 {
        Ok(body)
    } else {
        Err(library_error(&body, status))
    }
}

fn library_import(
    supervisor: &Supervisor,
    paths: &[String],
    choices: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let mut files = Vec::new();
    for path in paths {
        let contents = std::fs::read_to_string(path)
            .map_err(|error| format!("Could not read {path}: {error}"))?;
        files.push(contents);
    }
    let body = serde_json::json!({ "files": files, "choices": choices });
    let (status, result) =
        library_call(supervisor, "POST", "/api/library/import", Some(&body))?;
    if status == 200 || status == 400 {
        Ok(result)
    } else {
        Err(library_error(&result, status))
    }
}

fn library_delete(supervisor: &Supervisor, id: &str) -> Result<(), String> {
    let path = format!("/api/library/scripts/{id}");
    let (status, body) = library_call(supervisor, "DELETE", &path, None)?;
    if status == 200 {
        Ok(())
    } else {
        Err(library_error(&body, status))
    }
}

fn library_export(
    supervisor: &Supervisor,
    id: &str,
    dir: &Path,
) -> Result<String, String> {
    let path = format!("/api/library/scripts/{id}/export");
    let (status, exported) = library_call(supervisor, "GET", &path, None)?;
    if status != 200 {
        return Err(library_error(&exported, status));
    }
    let raw_name = exported
        .as_array()
        .and_then(|entries| entries.first())
        .and_then(|entry| entry.get("name"))
        .and_then(|name| name.as_str())
        .filter(|name| !name.is_empty())
        .unwrap_or("script");
    let name: String = raw_name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, ' ' | '.' | '_' | '-') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let stem = if name.is_empty() {
        "script".to_string()
    } else {
        name
    };
    std::fs::create_dir_all(dir)
        .map_err(|error| format!("Could not create the export folder: {error}"))?;
    let mut index = 1;
    let target = loop {
        let file_name = if index == 1 {
            format!("{stem}.json")
        } else {
            format!("{stem}-{index}.json")
        };
        let candidate = dir.join(file_name);
        if !candidate.exists() {
            break candidate;
        }
        index += 1;
    };
    let text = serde_json::to_string_pretty(&exported)
        .map_err(|error| error.to_string())?;
    std::fs::write(&target, text)
        .map_err(|error| format!("Could not save the script: {error}"))?;
    Ok(target.to_string_lossy().into_owned())
}

fn library_op(supervisor: &Supervisor, op: &serde_json::Value) -> serde_json::Value {
    let kind = op.get("op").and_then(|value| value.as_str()).unwrap_or("");
    let result: Result<serde_json::Value, String> = match kind {
        "import" => {
            let paths: Vec<String> = op
                .get("paths")
                .and_then(|value| value.as_array())
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|item| item.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default();
            let choices = op
                .get("choices")
                .cloned()
                .unwrap_or_else(|| serde_json::json!({}));
            library_import(supervisor, &paths, &choices)
        }
        "list" => library_list(supervisor),
        "export" => {
            let id = op.get("id").and_then(|value| value.as_str()).unwrap_or("");
            let dir = op
                .get("dir")
                .and_then(|value| value.as_str())
                .unwrap_or("");
            let dir_path = if dir.is_empty() {
                std::env::temp_dir()
            } else {
                PathBuf::from(dir)
            };
            library_export(supervisor, id, &dir_path).map(|path| serde_json::json!(path))
        }
        "delete" => {
            let id = op.get("id").and_then(|value| value.as_str()).unwrap_or("");
            library_delete(supervisor, id).map(|_| serde_json::Value::Null)
        }
        other => Err(format!("Unknown library operation: {other}")),
    };
    match result {
        Ok(value) => serde_json::json!({ "ok": value }),
        Err(error) => serde_json::json!({ "error": error }),
    }
}

fn run_library_ops(
    supervisor: &Supervisor,
    ops: &[serde_json::Value],
) -> Vec<serde_json::Value> {
    ops.iter().map(|op| library_op(supervisor, op)).collect()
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
                let trimmed = line.trim();
                if trimmed == "stop" {
                    break;
                }
                if trimmed.starts_with('{') {
                    if let Ok(value) =
                        serde_json::from_str::<serde_json::Value>(trimmed)
                    {
                        if let Some(ops) =
                            value.get("ops").and_then(|item| item.as_array())
                        {
                            for answer in run_library_ops(&supervisor, ops) {
                                let message = serde_json::json!({ "library": answer });
                                println!("{message}");
                            }
                            let _ = std::io::stdout().flush();
                        }
                    }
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
fn run_library_probe() {
    let supervisor = Supervisor::new();
    let path = match std::env::var("CLOCKINGHAM_LIBRARY_PROBE") {
        Ok(path) => path,
        Err(_) => {
            eprintln!("CLOCKINGHAM_LIBRARY_PROBE is not set");
            std::process::exit(1);
        }
    };
    let raw = match std::fs::read_to_string(&path) {
        Ok(raw) => raw,
        Err(error) => {
            eprintln!("Could not read library probe file: {error}");
            std::process::exit(1);
        }
    };
    let value: serde_json::Value = match serde_json::from_str(&raw) {
        Ok(value) => value,
        Err(error) => {
            eprintln!("Could not parse library probe file: {error}");
            std::process::exit(1);
        }
    };
    let ops = value
        .get("ops")
        .and_then(|item| item.as_array())
        .cloned()
        .unwrap_or_default();
    for answer in run_library_ops(&supervisor, &ops) {
        println!("{answer}");
    }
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
async fn pick_script_files(app: tauri::AppHandle) -> Result<Option<Vec<String>>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let picked = app
            .dialog()
            .file()
            .add_filter("JSON", &["json"])
            .blocking_pick_files();
        Ok(picked.map(|paths| {
            paths
                .into_iter()
                .map(|path| path.to_string())
                .collect::<Vec<String>>()
        }))
    })
    .await
    .map_err(|error| format!("Could not pick files: {error}"))?
}

#[tauri::command]
async fn list_scripts(state: tauri::State<'_, AppState>) -> Result<serde_json::Value, String> {
    let supervisor = Arc::clone(&state.supervisor);
    tauri::async_runtime::spawn_blocking(move || library_list(&supervisor))
        .await
        .map_err(|error| format!("Could not list scripts: {error}"))?
}

#[tauri::command]
async fn import_files(
    state: tauri::State<'_, AppState>,
    paths: Vec<String>,
    choices: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let supervisor = Arc::clone(&state.supervisor);
    tauri::async_runtime::spawn_blocking(move || {
        library_import(&supervisor, &paths, &choices)
    })
    .await
    .map_err(|error| format!("Could not import files: {error}"))?
}

#[tauri::command]
async fn export_script(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<serde_json::Value, String> {
    let supervisor = Arc::clone(&state.supervisor);
    let dir = app
        .path()
        .download_dir()
        .or_else(|_| app.path().app_data_dir())
        .unwrap_or_else(|_| std::env::temp_dir());
    tauri::async_runtime::spawn_blocking(move || {
        let path = library_export(&supervisor, &id, &dir)?;
        Ok::<serde_json::Value, String>(serde_json::json!({ "path": path }))
    })
    .await
    .map_err(|error| format!("Could not export the script: {error}"))?
}

#[tauri::command]
async fn delete_script(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    let supervisor = Arc::clone(&state.supervisor);
    tauri::async_runtime::spawn_blocking(move || library_delete(&supervisor, &id))
        .await
        .map_err(|error| format!("Could not delete the script: {error}"))?
}

#[tauri::command]
fn quit_app(app: tauri::AppHandle, state: tauri::State<AppState>) {
    state.supervisor.stop();
    app.exit(0);
}

fn run_app() {
    let supervisor = Arc::new(Supervisor::new());
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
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
            pick_script_files,
            list_scripts,
            import_files,
            export_script,
            delete_script,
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
        if args.iter().any(|arg| arg == "--library-probe") {
            run_library_probe();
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
