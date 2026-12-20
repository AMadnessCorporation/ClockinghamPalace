//! M3a.1 part 4: the updater finds a newer test release from a local manifest
//! fixture without a private key, refuses while a table is running, and detects
//! macOS App Translocation.

use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::Duration;

use clockingham_palace_lib::updater::{
	UpdateInfo, check_update, is_translocated_path, translocation_message,
};
use tauri_plugin_updater::UpdaterExt;

const TRANSLOCATION_MESSAGE: &str =
	"Move Clockingham Palace to Applications before updates can install.";
const REFUSAL_MESSAGE: &str = "Stop the table before updating.";

fn manifest(version: &str, notes: &str) -> String {
	format!(
		r#"{{
			"version": "{version}",
			"notes": "{notes}",
			"pub_date": "2026-01-01T00:00:00Z",
			"platforms": {{
				"test-target": {{
					"signature": "dummy-signature-not-needed-for-check",
					"url": "http://127.0.0.1:9/clockingham-palace-update.tar.gz"
				}}
			}}
		}}"#
	)
}

struct Fixture {
	url: String,
	requests: Arc<AtomicUsize>,
	stop: Arc<AtomicBool>,
	handle: Option<JoinHandle<()>>,
}

impl Fixture {
	fn serve(body: String) -> Self {
		let listener = TcpListener::bind("127.0.0.1:0").expect("bind fixture server");
		listener.set_nonblocking(true).expect("nonblocking listener");
		let address = listener.local_addr().expect("fixture address");
		let requests = Arc::new(AtomicUsize::new(0));
		let stop = Arc::new(AtomicBool::new(false));
		let thread_requests = Arc::clone(&requests);
		let thread_stop = Arc::clone(&stop);
		let handle = thread::spawn(move || {
			while !thread_stop.load(Ordering::SeqCst) {
				match listener.accept() {
					Ok((mut socket, _)) => {
						thread_requests.fetch_add(1, Ordering::SeqCst);
						socket
							.set_read_timeout(Some(Duration::from_secs(5)))
							.expect("read timeout");
						let mut reader =
							BufReader::new(socket.try_clone().expect("clone socket"));
						loop {
							let mut line = String::new();
							if reader.read_line(&mut line).expect("read request") == 0
								|| line == "\r\n"
							{
								break;
							}
						}
						let response = format!(
							"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
							body.len(),
							body
						);
						socket
							.write_all(response.as_bytes())
							.expect("write response");
						break;
					}
					Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
						thread::sleep(Duration::from_millis(5));
					}
					Err(error) => panic!("fixture accept failed: {error}"),
				}
			}
		});
		Self {
			url: format!("http://{address}/latest.json"),
			requests,
			stop,
			handle: Some(handle),
		}
	}
}

impl Drop for Fixture {
	fn drop(&mut self) {
		self.stop.store(true, Ordering::SeqCst);
		if let Some(handle) = self.handle.take() {
			let _ = handle.join();
		}
	}
}

fn updater_for(endpoint: &str) -> tauri_plugin_updater::Updater {
	let app = tauri::test::mock_builder()
		.plugin(
			tauri_plugin_updater::Builder::new()
				.pubkey("test-public-key")
				.build(),
		)
		.build(tauri::generate_context!())
		.expect("build mock app");
	let executable = if cfg!(target_os = "macos") {
		"/Applications/Clockingham Palace.app/Contents/MacOS/clockingham-palace"
	} else {
		"/opt/clockingham-palace/clockingham-palace"
	};
	app.updater_builder()
		.target("test-target")
		.executable_path(executable)
		.endpoints(vec![endpoint.parse().expect("parse fixture endpoint")])
		.expect("set fixture endpoint")
		.build()
		.expect("build updater")
}

#[test]
fn finds_a_newer_test_release_from_a_served_manifest_fixture() {
	let fixture = Fixture::serve(manifest("99.0.0", "Test release notes."));
	let found = tauri::async_runtime::block_on(check_update(updater_for(&fixture.url), false))
		.expect("check succeeds")
		.expect("newer release is found");
	assert_eq!(
		found,
		UpdateInfo {
			version: "99.0.0".to_string(),
			notes: Some("Test release notes.".to_string()),
		}
	);
	assert_eq!(fixture.requests.load(Ordering::SeqCst), 1);
}

#[test]
fn ignores_a_manifest_that_is_not_newer() {
	let fixture = Fixture::serve(manifest("0.0.1", "Old release notes."));
	let found =
		tauri::async_runtime::block_on(check_update(updater_for(&fixture.url), false))
			.expect("check succeeds");
	assert_eq!(found, None);
}

#[test]
fn refuses_to_check_while_a_table_is_running() {
	let listener = TcpListener::bind("127.0.0.1:0").expect("bind endpoint");
	listener.set_nonblocking(true).expect("nonblocking listener");
	let endpoint = format!(
		"http://{}/latest.json",
		listener.local_addr().expect("endpoint address")
	);
	let error = tauri::async_runtime::block_on(check_update(updater_for(&endpoint), true))
		.expect_err("update check is refused while a table is running");
	assert_eq!(error, REFUSAL_MESSAGE);
	thread::sleep(Duration::from_millis(100));
	assert!(
		matches!(listener.accept(), Err(ref error) if error.kind() == std::io::ErrorKind::WouldBlock),
		"the update endpoint must not be contacted while a table is running"
	);
}

#[test]
fn detects_macos_app_translocation_paths() {
	let relocated = "/private/var/folders/ab/cd1234/T/AppTranslocation/7E3A1C2D-0000-4000-8000-000000000000/d/Clockingham Palace.app/Contents/MacOS/clockingham-palace";
	let installed = "/Applications/Clockingham Palace.app/Contents/MacOS/clockingham-palace";
	assert!(is_translocated_path(Path::new(relocated)));
	assert!(is_translocated_path(Path::new(
		"/private/tmp/AppTranslocation/session/d/Clockingham Palace.app/Contents/MacOS/clockingham-palace"
	)));
	assert!(!is_translocated_path(Path::new(installed)));
	assert!(!is_translocated_path(Path::new(
		"/Users/player/Applications/Clockingham Palace.app/Contents/MacOS/clockingham-palace"
	)));
	assert!(!is_translocated_path(Path::new(
		"/Users/player/AppTranslocation-copy/Clockingham Palace.app/Contents/MacOS/clockingham-palace"
	)));
	assert_eq!(
		translocation_message(Path::new(relocated)),
		Some(TRANSLOCATION_MESSAGE)
	);
	assert_eq!(translocation_message(Path::new(installed)), None);
}
