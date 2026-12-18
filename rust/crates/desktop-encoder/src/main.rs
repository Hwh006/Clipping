//! Pick an encoder by actually encoding at the requested size. A driver may be
//! missing, busy, or unable to handle the resolution even if FFmpeg lists it.
//! Electron owns the save dialog, staging directory and active FFmpeg process.

use std::env;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

fn candidates(os: &str) -> &'static [&'static str] {
    match os {
        "macos" => &["h264_videotoolbox"],
        "windows" => &["h264_nvenc", "h264_qsv", "h264_amf", "h264_mf"],
        _ => &[],
    }
}

#[derive(Debug)]
struct Settings {
    width: u32,
    height: u32,
    numerator: u32,
    denominator: u32,
    quality: usize,
    sample_rate: u32,
    channels: u32,
    frames: u32,
}

impl Settings {
    fn parse(args: &[String]) -> Result<Self, &'static str> {
        let [w, h, n, d, quality, rate, ch, frames] = args else {
            return Err("Missing video settings");
        };
        let integer = |s: &str| s.parse::<u32>().map_err(|_| "Invalid integer");
        let settings = Self {
            width: integer(w)?,
            height: integer(h)?,
            numerator: integer(n)?,
            denominator: integer(d)?,
            quality: match quality.as_str() {
                "low" => 0,
                "medium" => 1,
                "high" => 2,
                "very_high" => 3,
                _ => return Err("Invalid quality"),
            },
            sample_rate: integer(rate)?,
            channels: integer(ch)?,
            frames: integer(frames)?,
        };
        let audio = (settings.sample_rate, settings.channels);
        if !(1..=8192).contains(&settings.width)
            || !(1..=8192).contains(&settings.height)
            || settings.width * settings.height > 4096 * 8192
            || settings.denominator == 0
            || settings.frames == 0
            || !(1.0..=240.0).contains(&settings.fps())
            || !matches!(audio, (0, 0) | (8000..=192000, 1..=8))
        {
            return Err("Unsupported video settings");
        }
        Ok(settings)
    }

    fn fps(&self) -> f64 {
        self.numerator as f64 / self.denominator as f64
    }

    fn video(&self, encoder: &str) -> Vec<String> {
        let pixels = self.width as f64 * self.height as f64 * self.fps();
        let bpp = [0.045, 0.085, 0.16, 0.30][self.quality];
        let bitrate = (pixels * bpp).clamp(250_000., 150_000_000.) as u64;
        let pixel_format = match encoder {
            "h264_qsv" | "h264_mf" => "nv12",
            _ => "yuv420p",
        };
        let mut args = vec![
            "-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2,scale=in_range=full:out_range=limited:out_color_matrix=bt709",
            "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
            "-pix_fmt", pixel_format, "-c:v", encoder,
        ];
        let rate = bitrate.to_string();
        if encoder == "libx264" {
            args.extend([
                "-preset",
                "veryfast",
                "-crf",
                ["28", "23", "19", "15"][self.quality],
            ]);
        } else {
            args.extend(["-b:v", &rate]);
            if encoder == "h264_mf" {
                args.extend(["-hw_encoding", "1"]);
            }
        }
        args.into_iter().map(String::from).collect()
    }

    fn probe(&self, ffmpeg: &str, encoder: &str) -> bool {
        let src = format!(
            "color=s={}x{}:r={}/{},format=rgba",
            self.width, self.height, self.numerator, self.denominator
        );
        let mut cmd = Command::new(ffmpeg);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
        }
        let Ok(mut child) = cmd
            .args(["-nostdin", "-f", "lavfi", "-i", &src, "-frames:v", "2"])
            .args(self.video(encoder))
            .args(["-f", "null", "-"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
        else {
            return false;
        };
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            match child.try_wait() {
                Ok(Some(status)) => return status.success(),
                Ok(None) if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(25))
                }
                _ => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return false;
                }
            }
        }
    }

    fn command(&self, encoder: &str) -> Vec<String> {
        let size = format!("{}x{}", self.width, self.height);
        let fps = format!("{}/{}", self.numerator, self.denominator);
        let mut input = vec![
            "-hide_banner",
            "-loglevel",
            "error",
            "-nostdin",
            "-n",
            "-xerror",
            "-f",
            "rawvideo",
            "-pixel_format",
            "rgba",
            "-video_size",
            &size,
            "-framerate",
            &fps,
            "-i",
            "pipe:0",
        ];
        let rate = self.sample_rate.to_string();
        let channels = self.channels.to_string();
        // -shortest can cut the last AAC packet while the video encoder drains.
        let duration = format!("{:.9}", self.frames as f64 / self.fps());
        if self.channels > 0 {
            input.extend([
                "-f",
                "f32le",
                "-ar",
                &rate,
                "-ac",
                &channels,
                "-i",
                "audio.pcm",
                "-map",
                "0:v:0",
                "-map",
                "1:a:0",
                "-c:a",
                "aac",
                "-b:a",
                "192k",
                "-ar",
                "48000",
                "-af",
                "apad",
                "-t",
                &duration,
            ]);
        }
        let mut args: Vec<_> = input.into_iter().map(String::from).collect();
        args.extend(self.video(encoder));
        args.extend(["-movflags", "+faststart", "video.mp4"].map(String::from));
        args
    }
}

fn main() -> Result<(), &'static str> {
    let mut args = env::args().skip(1);
    let ffmpeg = args.next().ok_or("Missing FFmpeg path")?;
    let settings = Settings::parse(&args.collect::<Vec<_>>())?;
    let encoder = candidates(env::consts::OS)
        .iter()
        .copied()
        .find(|encoder| settings.probe(&ffmpeg, encoder))
        .unwrap_or("libx264");
    // Only literals and normalized numbers cross this boundary. No shell,
    // filenames, or arbitrary command options come from the renderer.
    println!("{}", settings.command(encoder).join("\n"));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn settings() -> [String; 8] {
        ["641", "359", "30000", "1001", "high", "48000", "2", "30"].map(String::from)
    }

    #[test]
    fn platform_candidates() {
        assert_eq!(candidates("macos"), &["h264_videotoolbox"]);
        assert_eq!(
            candidates("windows"),
            &["h264_nvenc", "h264_qsv", "h264_amf", "h264_mf"]
        );
        assert!(candidates("other").is_empty());
    }

    #[test]
    fn exact_fps_and_stereo() {
        let args = Settings::parse(&settings()).unwrap().command("libx264");
        for arg in [
            "641x359",
            "30000/1001",
            "aac",
            "libx264",
            "audio.pcm",
            "1.001000000",
        ] {
            assert!(args.contains(&String::from(arg)));
        }
        assert_eq!(args.last().unwrap(), "video.mp4");
    }

    #[test]
    fn silent_export() {
        let mut params = settings();
        params[5] = "0".into();
        params[6] = "0".into();
        let args = Settings::parse(&params)
            .unwrap()
            .command("h264_videotoolbox");
        assert!(!args.contains(&"audio.pcm".to_string()));
        assert!(args.contains(&"h264_videotoolbox".to_string()));
    }

    #[test]
    fn reject_invalid_settings() {
        for (index, value) in [(0, "99999"), (1, "-1"), (3, "0"), (4, "high\n-i"), (5, "0")] {
            let mut params = settings();
            params[index] = value.into();
            assert!(Settings::parse(&params).is_err());
        }
    }
}
