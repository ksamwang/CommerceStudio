use std::io;
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

const MAX_FRAME: usize = 1_000_000;

async fn copy_frames(
    mut input: impl AsyncRead + Unpin,
    mut output: impl AsyncWrite + Unpin,
) -> io::Result<()> {
    loop {
        let mut size = [0u8; 4];
        if input.read(&mut size[..1]).await? == 0 {
            return Ok(());
        }
        input.read_exact(&mut size[1..]).await?;
        let length = u32::from_le_bytes(size) as usize;
        if length > MAX_FRAME {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Native frame exceeds limit",
            ));
        }
        let mut body = vec![0; length];
        input.read_exact(&mut body).await?;
        output.write_all(&size).await?;
        output.write_all(&body).await?;
        output.flush().await?;
    }
}
fn endpoint() -> String {
    if let Ok(value) = std::env::var("COMMERCE_BROWSER_PIPE") {
        return value;
    }
    let user = std::env::var("USERNAME")
        .or_else(|_| std::env::var("USER"))
        .unwrap_or_else(|_| "user".into());
    let user: String = user
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if cfg!(windows) {
        format!(r"\\.\pipe\commercestudio-browser-{user}")
    } else {
        std::env::temp_dir()
            .join(format!("commercestudio-browser-{user}.sock"))
            .to_string_lossy()
            .into_owned()
    }
}
#[cfg(windows)]
async fn connect(path: &str) -> io::Result<tokio::net::windows::named_pipe::NamedPipeClient> {
    tokio::net::windows::named_pipe::ClientOptions::new().open(path)
}
#[cfg(unix)]
async fn connect(path: &str) -> io::Result<tokio::net::UnixStream> {
    tokio::net::UnixStream::connect(path).await
}
async fn run() -> io::Result<()> {
    let path = endpoint();
    let deadline = std::time::Instant::now() + Duration::from_secs(20);
    let pipe = loop {
        match connect(&path).await {
            Ok(pipe) => break pipe,
            Err(error) if std::time::Instant::now() >= deadline => return Err(error),
            Err(_) => tokio::time::sleep(Duration::from_millis(250)).await,
        }
    };
    let (incoming, outgoing) = tokio::io::split(pipe);
    // Overlapped pipe IO permits simultaneous read and write on Windows.
    // End the process when either peer closes; blocking stdio tasks must not keep it alive.
    tokio::select! {
        result = copy_frames(incoming, tokio::io::stdout()) => result,
        result = copy_frames(tokio::io::stdin(), outgoing) => result,
    }
}
fn main() {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let code = match runtime.block_on(run()) {
        Ok(()) => 0,
        Err(error) => {
            eprintln!("CommerceStudio native bridge: {error}");
            1
        }
    };
    std::process::exit(code);
}
#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn preserves_native_frames_and_rejects_partial_messages() {
        let body = "{\"text\":\"浏览器\"}".as_bytes();
        let mut frame = (body.len() as u32).to_le_bytes().to_vec();
        frame.extend_from_slice(body);
        let mut output = Vec::new();
        copy_frames(&frame[..], &mut output).await.unwrap();
        assert_eq!(frame, output);
        assert!(
            copy_frames(&frame[..frame.len() - 1], Vec::new())
                .await
                .is_err()
        );
        assert!(
            copy_frames(&(MAX_FRAME as u32 + 1).to_le_bytes()[..], Vec::new())
                .await
                .is_err()
        );
    }
}
