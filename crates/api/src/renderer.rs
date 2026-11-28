use std::env;
use std::io::{self, BufReader, Read, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};

use serde_json::Value;

#[derive(Default)]
pub struct Renderer(Option<Worker>);

impl Renderer {
    pub fn start(&mut self) -> io::Result<()> {
        if self.0.is_none() {
            self.0 = Some(Worker::start()?);
        }
        Ok(())
    }

    pub fn render(&mut self, request: &Value) -> Result<Vec<u8>, String> {
        self.start()
            .map_err(|err| format!("Could not start Crucible: {err}"))?;
        match self.0.as_mut().expect("started worker").render(request) {
            Ok(render) => render,
            Err(err) => {
                self.0 = None;
                Err(format!("Crucible worker disconnected: {err}"))
            }
        }
    }
}

struct Worker {
    process: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
}

impl Worker {
    fn start() -> io::Result<Self> {
        let script = worker_script().ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::NotFound,
                "render-worker.mjs was not found. Set BOGGLED_RENDER_WORKER",
            )
        })?;
        let mut command =
            Command::new(env::var_os("BOGGLED_NODE").unwrap_or_else(|| "node".into()));
        command
            .arg(script)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000); // CREATE_NO_WINDOW
        }
        let mut process = command.spawn()?;
        let input = process.stdin.take().expect("piped stdin");
        let output = BufReader::new(process.stdout.take().expect("piped stdout"));
        Ok(Self {
            process,
            input,
            output,
        })
    }

    fn render(&mut self, request: &Value) -> io::Result<Result<Vec<u8>, String>> {
        serde_json::to_writer(&mut self.input, request)?;
        self.input.write_all(b"\n")?;
        self.input.flush()?;
        let mut header = [0; 5];
        self.output.read_exact(&mut header)?;
        let len = u32::from_be_bytes(header[..4].try_into().expect("length field")) as usize;
        if len > 32 * 1024 * 1024 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "oversized render reply",
            ));
        }
        let mut bytes = vec![0; len];
        self.output.read_exact(&mut bytes)?;
        Ok(if header[4] == 0 {
            Ok(bytes)
        } else {
            Err(String::from_utf8_lossy(&bytes).into_owned())
        })
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        let _ = self.process.kill();
        let _ = self.process.wait();
    }
}

fn worker_script() -> Option<PathBuf> {
    if let Some(path) = env::var_os("BOGGLED_RENDER_WORKER") {
        return Some(path.into());
    }
    let exe = env::current_exe().ok();
    let cwd = env::current_dir().ok();
    for base in exe
        .iter()
        .filter_map(|path| path.parent())
        .chain(cwd.iter().map(PathBuf::as_path))
    {
        for dir in base.ancestors() {
            for relative in ["render-worker.mjs", "web/render-worker.mjs"] {
                let candidate = dir.join(relative);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }
    None
}
