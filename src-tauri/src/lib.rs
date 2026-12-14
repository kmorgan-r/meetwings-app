// Learn more about Tauri commands at https://tauri.app/develop/calling-rust/
mod activate;
mod api;
mod capture;
mod crash_reporting;
mod db;
mod google;
mod graph;
mod meeting_detect;
mod notion_token;
mod oauth;
mod shortcuts;
mod window;
use std::sync::{Arc, Mutex};
use tauri::Manager;
#[cfg(target_os = "macos")]
use tauri::{AppHandle, WebviewWindow};
use tauri_plugin_posthog::{init as posthog_init, PostHogConfig, PostHogOptions};
use tokio::task::JoinHandle;
mod speaker;
use capture::CaptureState;
use speaker::VadConfig;

#[cfg(target_os = "macos")]
#[allow(deprecated)]
use tauri_nspanel::{cocoa::appkit::NSWindowCollectionBehavior, panel_delegate, WebviewWindowExt};

#[derive(Default)]
pub struct AudioState {
    stream_task: Arc<Mutex<Option<JoinHandle<()>>>>,
    vad_config: Arc<Mutex<VadConfig>>,
    is_capturing: Arc<Mutex<bool>>,
}

#[tauri::command]
fn get_app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

/// `sysctl.proc_translated` for this process: 1 for an Intel build running
/// under Rosetta on Apple Silicon, 0 when native on Apple Silicon, and `None`
/// on an Intel Mac, which has no such sysctl.
#[cfg(target_os = "macos")]
fn proc_translated() -> Option<i32> {
    let mut value: libc::c_int = 0;
    let mut size = std::mem::size_of::<libc::c_int>();
    // SAFETY: the name is NUL-terminated, and `value`/`size` describe a
    // writable c_int that the kernel fills in.
    let rc = unsafe {
        libc::sysctlbyname(
            c"sysctl.proc_translated".as_ptr(),
            (&mut value as *mut libc::c_int).cast(),
            &mut size,
            std::ptr::null_mut(),
            0,
        )
    };
    (rc == 0).then_some(value)
}

/// Whether this is an Intel build running under Rosetta on Apple Silicon
/// (#114). The dashboard shows a notice pointing to the arm64 download, since
/// the updater keeps an Intel install on Intel builds.
#[tauri::command]
fn is_rosetta_translated() -> bool {
    #[cfg(target_os = "macos")]
    {
        proc_translated() == Some(1)
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

/// First detection.log line of a run: which build this is (#114). On macOS,
/// `proc_translated=1` means an Intel build running under Rosetta on Apple
/// Silicon, and an empty value means a native Intel Mac.
fn log_build_info(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        #[cfg(target_os = "macos")]
        let os = {
            let run = |cmd: &str, args: &[&str]| {
                std::process::Command::new(cmd)
                    .args(args)
                    .output()
                    .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
                    .unwrap_or_default()
            };
            format!(
                " macos={} proc_translated={}",
                run("/usr/bin/sw_vers", &["-productVersion"]),
                proc_translated().map(|v| v.to_string()).unwrap_or_default()
            )
        };
        #[cfg(not(target_os = "macos"))]
        let os = "";
        meeting_detect::log_line(
            &app,
            &format!(
                "app start version={} arch={}{os}",
                env!("CARGO_PKG_VERSION"),
                std::env::consts::ARCH
            ),
        );
    });
}

/// Route `tracing` events to stdout.
///
/// Without this, every `tracing::debug!`/`warn!` in the crate compiles to a
/// no-op at runtime: the macros record into a global subscriber, and with none
/// installed the events are dropped. Code that looks like it reports failures
/// reports nothing. `meeting_detect` is the case that motivated this - its poll
/// loop logs the COM/WASAPI failure paths that are otherwise indistinguishable
/// from "no meeting is running", so a systematic failure there presents as the
/// feature quietly never firing.
///
/// `RUST_LOG` overrides the default when set, using the usual env-filter syntax
/// (`RUST_LOG=meetwings_lib::meeting_detect=trace`). The default deliberately
/// scopes to this crate: `debug` across every dependency is unreadable.
///
/// `try_init` rather than `init` so a second call - a test harness, or a mobile
/// entry point invoked twice - returns Err instead of panicking on startup.
///
/// SCOPE, so the next reader does not over-trust this: the writer is stdout, and
/// release builds on Windows set `windows_subsystem = "windows"` (main.rs:2), so
/// there is no console attached and these events go nowhere in a shipped build.
/// This buys developer observability, NOT diagnosis of user-reported issues. A
/// file sink (tracing-appender, into the app data dir) is what that would need,
/// and it brings its own questions - rotation, retention, and what a privacy
/// first app is willing to persist to disk.
fn init_tracing() {
    use tracing_subscriber::{fmt, EnvFilter};

    // Quieter by default in release. `debug` is the right default while
    // developing, but a release build launched from a terminal (macOS/Linux,
    // where the no-console note above does not apply) should not narrate its
    // failure paths unless asked. RUST_LOG still opts back in.
    //
    // The `meetwings` half of each pair is inert today - the bin crate is a
    // one-line call into this lib and has no tracing calls of its own. Kept so
    // that a future call site in main.rs is covered by default rather than
    // silently filtered, which is the exact failure this whole function exists
    // to remove.
    let fallback = if cfg!(debug_assertions) {
        "meetwings_lib=debug,meetwings=debug"
    } else {
        "meetwings_lib=info,meetwings=info"
    };

    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new(fallback));

    // ANSI only where a terminal is actually expected. A release build with its
    // stdout redirected to a file would otherwise write escape sequences into it.
    let _ = fmt()
        .with_env_filter(filter)
        .with_target(true)
        .with_ansi(cfg!(debug_assertions))
        .try_init();

    // One event on the healthy path, so "no log output" is unambiguous: it means
    // the subscriber failed to install, not that nothing has gone wrong yet.
    // Every other tracing call in this crate sits on a failure path, which would
    // otherwise make a broken subscriber indistinguishable from a quiet one.
    tracing::info!(version = env!("CARGO_PKG_VERSION"), "tracing initialized");
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Before the builder: a failure during plugin or state setup is exactly the
    // kind of thing worth having logs for.
    init_tracing();

    // Before the builder: with the minidump integration this binary re-executes
    // itself as the crash reporter, and that child never returns from init.
    // Keep the guard bound for all of run(): dropping it closes the client.
    let crash_reporting = crash_reporting::init();
    #[cfg(feature = "crash-test")]
    crash_reporting::maybe_crash_test();

    // Get PostHog API key
    let posthog_api_key = option_env!("POSTHOG_API_KEY").unwrap_or("").to_string();
    #[allow(unused_mut)]
    let mut builder = tauri::Builder::default()
        // FIRST, per the plugin's own requirement: a second launch must exit
        // before any state or window setup runs. Two processes would share one
        // keychain refresh token and double-redeem it, tripping Entra's replay
        // detection (graph/mod.rs, `GraphState::refresh_op`'s doc comment).
        //
        // `tauri dev` shares the `com.meetwings.app` identifier with the
        // installed app, so it exits at once while the installed app runs.
        // Deliberate: both also share the `com.meetwings.graph` keychain
        // service, and gating this on `debug_assertions` would bring the
        // double redemption back. Quit the installed app before `tauri dev`.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            // The dashboard, not the overlay: `main` is the 54px skipTaskbar
            // overlay whose visibility the toggle shortcut tracks in its own
            // state (shortcuts.rs `is_hidden`), which a direct show() here
            // would desync. An existing dashboard is restored directly, in
            // this sync callback, rather than through async `open_dashboard`.
            if let Some(dashboard) = app.get_webview_window("dashboard") {
                let _ = dashboard.unminimize();
                let _ = dashboard.show();
                let _ = dashboard.set_focus();
            } else {
                // `open_dashboard` is async for the reason on its own doc
                // comment, so it runs on the async runtime, not here.
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    if let Err(e) = window::open_dashboard(app).await {
                        tracing::warn!("second launch: open_dashboard failed: {e}");
                    }
                });
            }
        }))
        // A second launch's `meetwings://` URL reaches the running app's
        // `onOpenUrl` through single-instance's `deep-link` feature. The URL
        // carries a team key: never log it or argv.
        .plugin(tauri_plugin_deep_link::init())
        .plugin(
            tauri_plugin_sql::Builder::default()
                .add_migrations("sqlite:meetwings.db", db::migrations())
                .build(),
        )
        .manage(AudioState::default())
        .manage(CaptureState::default())
        .manage(window::ContentProtectionState::default())
        .manage(window::OverlayMinimizeState::default())
        .manage(window::OverlayAnchorState::default())
        .manage(shortcuts::RegisteredShortcuts::default())
        .manage(shortcuts::LicenseState::default())
        .manage(shortcuts::MoveWindowState::default())
        .manage(meeting_detect::MeetingWatcherState::default())
        .manage(graph::GraphState::default())
        .manage(google::GoogleState::default())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_keychain::init())
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_shell::init()) // Add shell plugin
        .plugin(posthog_init(PostHogConfig {
            api_key: posthog_api_key,
            options: Some(PostHogOptions {
                // disable session recording
                disable_session_recording: Some(true),
                // disable pageview
                capture_pageview: Some(false),
                // disable pageleave
                capture_pageleave: Some(false),
                ..Default::default()
            }),
            ..Default::default()
        }))
        .plugin(tauri_plugin_machine_uid::init());
    if let Some((_, sentry_plugin)) = &crash_reporting {
        builder = builder.plugin(sentry_plugin.clone());
    }
    #[cfg(target_os = "macos")]
    {
        builder = builder.plugin(tauri_nspanel::init());
    }
    #[cfg(target_os = "windows")]
    {
        builder = builder.manage(shortcuts::WindowVisibility {
            // Inverted flag: `true` means the bar is showing (see `reveal_overlay`).
            is_hidden: Mutex::new(true),
        });
    }
    #[allow(unused_mut)]
    let mut builder = builder
        .invoke_handler(tauri::generate_handler![
            get_app_version,
            is_rosetta_translated,
            window::set_window_size,
            window::open_dashboard,
            window::toggle_dashboard,
            window::move_window,
            window::set_content_protection,
            window::minimize_overlay,
            window::restore_overlay,
            window::is_overlay_minimized,
            capture::capture_to_base64,
            capture::start_screen_capture,
            capture::capture_selected_area,
            capture::close_overlay_window,
            shortcuts::check_shortcuts_registered,
            shortcuts::get_registered_shortcuts,
            shortcuts::update_shortcuts,
            shortcuts::validate_shortcut_key,
            shortcuts::set_license_status,
            shortcuts::set_app_icon_visibility,
            shortcuts::set_always_on_top,
            shortcuts::exit_app,
            shortcuts::reveal_overlay,
            activate::activate_license_api,
            activate::deactivate_license_api,
            activate::validate_license_api,
            activate::mask_license_key_cmd,
            activate::get_checkout_url,
            activate::secure_storage_save,
            activate::secure_storage_get,
            activate::secure_storage_remove,
            api::transcribe_audio,
            api::chat_stream_response,
            api::fetch_models,
            api::create_system_prompt,
            api::check_license_status,
            api::get_activity,
            speaker::start_system_audio_capture,
            speaker::stop_system_audio_capture,
            speaker::manual_stop_continuous,
            speaker::check_system_audio_access,
            speaker::request_system_audio_access,
            speaker::prime_system_audio_access,
            speaker::open_microphone_settings,
            speaker::get_vad_config,
            speaker::update_vad_config,
            speaker::get_capture_status,
            speaker::get_audio_sample_rate,
            meeting_detect::start_meeting_watcher,
            meeting_detect::stop_meeting_watcher,
            meeting_detect::get_meeting_watcher_status,
            meeting_detect::update_meeting_watch_lists,
            meeting_detect::confirm_meeting_candidate,
            meeting_detect::list_capture_sessions,
            meeting_detect::log_detection,
            // The four commands below return GraphStatus or CurrentMeetings.
            // Both are scanned for credential-shaped keys by
            // graph::tests::no_exposed_command_return_type_serializes_a_credential
            // - adding a command here with a NEW return struct must add that
            // struct to that test's `payloads` vec too; nothing else checks it.
            graph::graph_connect,
            graph::graph_disconnect,
            graph::graph_status,
            graph::graph_current_meetings,
            // Google: connect and status return GraphStatus, google_current_meetings returns CurrentMeetings (both scanned by the same test); disconnect returns ().
            google::google_connect,
            google::google_disconnect,
            google::google_status,
            google::google_current_meetings,
            // Notion token: deliberately returns the credential to the webview (spec §7/§9: plugin-http + JS redactor). Not a Graph payload; the scan above does not apply.
            notion_token::notion_keychain_available,
            notion_token::notion_token_set,
            notion_token::notion_token_get,
            notion_token::notion_token_clear,
        ])
        .setup(|app| {
            // Setup main window positioning
            window::setup_main_window(app).expect("Failed to setup main window");
            log_build_info(app.handle().clone());
            #[cfg(target_os = "macos")]
            init(app.app_handle());

            // macOS registers the scheme from the bundle's Info.plist.
            #[cfg(any(windows, target_os = "linux"))]
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                if let Err(e) = app.deep_link().register_all() {
                    tracing::warn!("deep link register failed: {e}");
                }
            }

            let app_handle = app.handle();
            if app_handle.get_webview_window("dashboard").is_none() {
                if let Err(e) = window::create_dashboard_window(app_handle) {
                    eprintln!("Failed to create dashboard window on startup: {}", e);
                }
            }

            #[cfg(desktop)]
            {
                use tauri_plugin_autostart::MacosLauncher;

                #[allow(deprecated, unexpected_cfgs)]
                if let Err(e) = app.handle().plugin(tauri_plugin_autostart::init(
                    MacosLauncher::LaunchAgent,
                    Some(vec![]),
                )) {
                    eprintln!("Failed to initialize autostart plugin: {}", e);
                }
            }

            // Initialize global shortcut plugin with centralized handler
            app.handle()
                .plugin(
                    tauri_plugin_global_shortcut::Builder::new()
                        .with_handler(move |app, shortcut, event| {
                            use tauri_plugin_global_shortcut::{Shortcut, ShortcutState};

                            let action_id = {
                                let state = app.state::<shortcuts::RegisteredShortcuts>();
                                let registered = match state.shortcuts.lock() {
                                    Ok(guard) => guard,
                                    Err(poisoned) => {
                                        eprintln!("Mutex poisoned in handler, recovering...");
                                        poisoned.into_inner()
                                    }
                                };

                                registered.iter().find_map(|(action_id, shortcut_str)| {
                                    if let Ok(s) = shortcut_str.parse::<Shortcut>() {
                                        if &s == shortcut {
                                            return Some(action_id.clone());
                                        }
                                    }
                                    None
                                })
                            };

                            if let Some(action_id) = action_id {
                                match event.state() {
                                    ShortcutState::Pressed => {
                                        if let Some(direction) =
                                            action_id.strip_prefix("move_window_")
                                        {
                                            shortcuts::start_move_window(app, direction);
                                        } else {
                                            eprintln!("Shortcut triggered: {}", action_id);
                                            shortcuts::handle_shortcut_action(app, &action_id);
                                        }
                                    }
                                    ShortcutState::Released => {
                                        if let Some(direction) =
                                            action_id.strip_prefix("move_window_")
                                        {
                                            shortcuts::stop_move_window(app, direction);
                                        }
                                    }
                                }
                            }
                        })
                        .build(),
                )
                .expect("Failed to initialize global shortcut plugin");
            if let Err(e) = shortcuts::setup_global_shortcuts(app.handle()) {
                eprintln!("Failed to setup global shortcuts: {}", e);
            }
            Ok(())
        });

    // Add macOS-specific permissions plugin
    #[cfg(target_os = "macos")]
    {
        builder = builder.plugin(tauri_plugin_macos_permissions::init());
    }

    builder
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(target_os = "macos")]
#[allow(deprecated, unexpected_cfgs)]
fn init(app_handle: &AppHandle) {
    let window: WebviewWindow = app_handle.get_webview_window("main").unwrap();

    let panel = window.to_panel().unwrap();

    let delegate = panel_delegate!(MyPanelDelegate {
        window_did_become_key,
        window_did_resign_key
    });

    let handle = app_handle.to_owned();

    delegate.set_listener(Box::new(move |delegate_name: String| {
        match delegate_name.as_str() {
            "window_did_become_key" => {
                let app_name = handle.package_info().name.to_owned();

                println!("[info]: {:?} panel becomes key window!", app_name);
            }
            "window_did_resign_key" => {
                println!("[info]: panel resigned from key window!");
            }
            _ => (),
        }
    }));

    // Set the window to float level
    #[allow(non_upper_case_globals)]
    const NSFloatWindowLevel: i32 = 4;
    panel.set_level(NSFloatWindowLevel);

    #[allow(non_upper_case_globals)]
    const NSWindowStyleMaskNonActivatingPanel: i32 = 1 << 7;
    panel.set_style_mask(NSWindowStyleMaskNonActivatingPanel);

    #[allow(deprecated)]
    panel.set_collection_behaviour(
        NSWindowCollectionBehavior::NSWindowCollectionBehaviorFullScreenAuxiliary
            | NSWindowCollectionBehavior::NSWindowCollectionBehaviorCanJoinAllSpaces,
    );

    panel.set_delegate(delegate);
}

// An arm64 process is never translated, so on Apple Silicon (CI's macos-latest)
// this checks the sysctl call itself: it succeeds and reads 0. The Rosetta case
// needs an x86_64 build run on Apple Silicon, which CI does not do.
#[cfg(all(test, target_os = "macos", target_arch = "aarch64"))]
mod rosetta_tests {
    #[test]
    fn a_native_apple_silicon_build_reads_proc_translated_as_zero() {
        assert_eq!(super::proc_translated(), Some(0));
        assert!(!super::is_rosetta_translated());
    }
}
