use crate::{debug_print, window};
use cef::*;
use std::{
    env,
    io::{Read, Write},
    os::unix::net::{UnixListener, UnixStream},
    path::PathBuf,
    process,
    time::{Duration, Instant},
};

fn socket_path() -> PathBuf {
    let name = format!(
        "kute-instance-{}{}.sock",
        unsafe { libc::getuid() },
        if crate::modules::bench::active() { "-bench" } else { "" }
    );
    env::temp_dir().join(name)
}

wrap_task! {
    struct ArgsTask {
        args: String,
    }

    impl Task {
        fn execute(&self) {
            window::receive_args(&self.args);
        }
    }
}

fn listen(listener: UnixListener) {
    std::thread::spawn(move || {
        for mut stream in listener.incoming().flatten() {
            let mut args = String::new();
            stream.set_read_timeout(Some(Duration::from_secs(2))).ok();
            if stream.read_to_string(&mut args).is_ok() {
                debug_print!("instance: args from another instance: {args}");
                let mut task = ArgsTask::new(args);
                post_task(ThreadId::UI, Some(&mut task));
            }
        }
    });
}

pub fn register() {
    let path = socket_path();
    if let Ok(listener) = UnixListener::bind(&path) {
        listen(listener);
        return;
    }
    if let Ok(mut stream) = UnixStream::connect(&path) {
        eprintln!("Instance already running");
        let args = env::args().skip(1).collect::<Vec<String>>().join(" ");
        stream.write_all(args.as_bytes()).ok();
        process::exit(0);
    }
    std::fs::remove_file(&path).ok();
    if let Ok(listener) = UnixListener::bind(&path) {
        listen(listener);
    }
}

pub fn wait_for(pid: u32) {
    let started = Instant::now();
    while super::sys::alive(pid) && started.elapsed() < Duration::from_secs(15) {
        std::thread::sleep(Duration::from_millis(50));
    }
}
