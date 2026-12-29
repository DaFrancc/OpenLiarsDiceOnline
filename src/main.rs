//! Open Liar's Dice: one person runs this, everyone plays in a browser.

use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        ConnectInfo, State,
    },
    http::header,
    response::{IntoResponse, Response},
    routing::get,
    Router,
};
use futures_util::{SinkExt, StreamExt};
use rand::{seq::IndexedRandom, Rng};
use std::{
    collections::HashMap,
    net::{IpAddr, SocketAddr, UdpSocket},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use liars::table::{bye, Hello, Invite, Request, Table};
use tokio::{
    sync::{mpsc, Semaphore},
    time::timeout,
};

const HELP: &str = "\
Open Liar's Dice server

Usage: open-liars-dice [options]

  --port <number>      Port to listen on (default 8080)
  --password <text>    Table password (default: a new random one each run)
  --no-password        Let anyone with the link sit down
  --no-open            Don't open the host's browser automatically
  --help               Show this message
";

const MAX_TRIES: u32 = 20;
const TRY_WINDOW: Duration = Duration::from_secs(300);

struct App {
    table: Mutex<Table>,
    tries: Mutex<HashMap<IpAddr, (u32, Instant)>>,
    slots: Arc<Semaphore>,
    started: Instant,
}

impl App {
    fn now(&self) -> Duration {
        self.started.elapsed()
    }
}

struct Options {
    port: u16,
    password: Option<String>,
    open: bool,
}

fn parse_args(mut args: impl Iterator<Item = String>) -> Result<Option<Options>, String> {
    let mut o = Options { port: 8080, password: None, open: true };
    while let Some(a) = args.next() {
        let mut value = || args.next().ok_or(format!("{a} needs a value"));
        match a.as_str() {
            "--port" => {
                o.port = value()?.parse().ok().filter(|p| *p > 0).ok_or("--port needs a number from 1 to 65535")?
            }
            "--password" => o.password = Some(value()?.trim().to_string()),
            "--no-password" => o.password = Some(String::new()),
            "--no-open" => o.open = false,
            "--help" | "-h" => return Ok(None),
            _ => return Err(format!("I don't know the option {a}")),
        }
    }
    Ok(Some(o))
}

fn random_password() -> String {
    const WORDS: [&str; 32] = [
        "amber", "anchor", "barrel", "beacon", "brandy", "candle", "cobalt", "compass", "copper",
        "falcon", "gallon", "goblet", "harbor", "hazel", "island", "jackal", "lantern", "magpie",
        "marble", "mutiny", "otter", "parrot", "pewter", "pirate", "raven", "rigging", "rudder",
        "saddle", "tavern", "tiller", "velvet", "walnut",
    ];
    let mut r = rand::rng();
    let mut w = || *WORDS.choose(&mut r).unwrap();
    let (a, b) = (w(), w());
    format!("{a}-{b}-{:03}", r.random_range(0..1000))
}

/// The address other machines on this network would use. Sends no traffic.
fn lan_ip() -> Option<IpAddr> {
    let s = UdpSocket::bind("0.0.0.0:0").ok()?;
    s.connect("192.0.2.1:9").ok()?;
    s.local_addr().ok().map(|a| a.ip()).filter(|ip| !ip.is_loopback() && !ip.is_unspecified())
}

fn open_browser(url: &str) {
    use std::process::{Command, Stdio};
    let mut c = if cfg!(windows) {
        let mut c = Command::new("rundll32");
        c.arg("url.dll,FileProtocolHandler");
        c
    } else {
        Command::new("xdg-open")
    };
    let _ = c.arg(url).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn();
}

/// A double-clicked console window would vanish with the message still in it.
fn fail(message: &str) -> ! {
    eprintln!("{message}");
    if cfg!(windows) {
        eprintln!("\nPress Enter to close.");
        let _ = std::io::stdin().read_line(&mut String::new());
    }
    std::process::exit(1)
}

#[tokio::main]
async fn main() {
    let options = match parse_args(std::env::args().skip(1)) {
        Ok(Some(o)) => o,
        Ok(None) => return print!("{HELP}"),
        Err(e) => fail(&format!("{e}\n\n{HELP}")),
    };
    let port = options.port;
    let password = options.password.unwrap_or_else(random_password);
    let host_key = format!("{:032x}", rand::rng().random::<u128>());
    let lan = lan_ip().map(|ip| format!("http://{ip}:{port}"));

    let listener = match tokio::net::TcpListener::bind(("0.0.0.0", port)).await {
        Ok(l) => l,
        Err(e) => fail(&format!(
            "Couldn't listen on port {port}: {e}\nIs the server already running? You can pick another port with --port."
        )),
    };

    let host_url = format!("http://localhost:{port}/#host={host_key}");
    println!("Open Liar's Dice is running. Keep this window open while you play.\n");
    println!("  You (the host):   {host_url}");
    println!("                    Keep this link to yourself: it controls the table.");
    if let Some(l) = &lan {
        println!("  Same network:     {l}");
    }
    println!("  Over the internet: http://<your public IP>:{port}  (forward TCP port {port} to this computer)");
    match password.as_str() {
        "" => println!("  Password:         none\n"),
        p => println!("  Password:         {p}\n"),
    }
    println!("Press Ctrl+C to stop.");

    let app = Arc::new(App {
        table: Mutex::new(Table::new(host_key, Invite { password, port, lan }, rand::rng().random())),
        tries: Mutex::default(),
        slots: Arc::new(Semaphore::new(100)),
        started: Instant::now(),
    });
    let ticking = app.clone();
    tokio::spawn(async move {
        let mut every = tokio::time::interval(Duration::from_millis(100));
        every.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            every.tick().await;
            ticking.table.lock().unwrap().tick(ticking.now());
        }
    });
    if options.open {
        open_browser(&host_url);
    }

    let page = |kind: &'static str, body: &'static [u8]| get(move || async move { asset(kind, body, "no-cache") });
    let router = Router::new()
        .route("/", page("text/html; charset=utf-8", include_bytes!("../web/index.html")))
        .route("/style.css", page("text/css; charset=utf-8", include_bytes!("../web/style.css")))
        .route("/app.js", page("text/javascript; charset=utf-8", include_bytes!("../web/app.js")))
        .route("/scene.js", page("text/javascript; charset=utf-8", include_bytes!("../web/scene.js")))
        // The page asks for this by version, so browsers may keep it for good.
        .route(
            "/vendor/three.js",
            get(|| async { asset("text/javascript; charset=utf-8", include_bytes!("../web/vendor/three.js"), "public, max-age=31536000, immutable") }),
        )
        .route("/icon.svg", page("image/svg+xml", include_bytes!("../web/icon.svg")))
        .route("/fonts/caprasimo.woff2", page("font/woff2", include_bytes!("../web/fonts/caprasimo.woff2")))
        .route("/fonts/figtree.woff2", page("font/woff2", include_bytes!("../web/fonts/figtree.woff2")))
        .route("/ws", get(upgrade))
        .layer(tower_http::compression::CompressionLayer::new())
        .with_state(app);
    let service = router.into_make_service_with_connect_info::<SocketAddr>();
    if let Err(e) = axum::serve(listener, service).await {
        fail(&format!("The server stopped: {e}"));
    }
}

fn asset(kind: &'static str, body: &'static [u8], cache: &'static str) -> Response {
    (
        [
            (header::CONTENT_TYPE, kind),
            (header::CACHE_CONTROL, cache),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (header::REFERRER_POLICY, "no-referrer"),
            (
                header::CONTENT_SECURITY_POLICY,
                "default-src 'self'; img-src 'self' data:; connect-src 'self' ws: wss:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
            ),
        ],
        body,
    )
        .into_response()
}

async fn upgrade(
    ws: WebSocketUpgrade,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    State(app): State<Arc<App>>,
) -> Response {
    ws.max_message_size(8 * 1024).on_upgrade(move |socket| async move {
        // Beyond the limit the socket is simply dropped.
        if let Ok(_slot) = app.slots.clone().try_acquire_owned() {
            connection(socket, addr.ip(), &app).await;
        }
    })
}

/// Counts wrong passwords per address, so a table can't be guessed into.
fn locked_out(app: &App, ip: IpAddr, failed: bool) -> bool {
    let mut tries = app.tries.lock().unwrap();
    let now = Instant::now();
    tries.retain(|_, (_, since)| now < *since + TRY_WINDOW);
    if failed {
        tries.entry(ip).or_insert((0, now)).0 += 1;
    }
    tries.get(&ip).is_some_and(|(n, _)| *n >= MAX_TRIES)
}

async fn connection(mut socket: WebSocket, ip: IpAddr, app: &App) {
    let Ok(Some(Ok(Message::Text(first)))) = timeout(Duration::from_secs(10), socket.recv()).await else {
        return;
    };
    let Ok(hello) = serde_json::from_str::<Hello>(&first) else { return };

    let (tx, mut rx) = mpsc::channel::<String>(128);
    let admitted = app.table.lock().unwrap().admits(&hello);
    let joined = if !admitted && locked_out(app, ip, false) {
        Err("Too many wrong passwords. Try again in a few minutes.".to_string())
    } else {
        app.table.lock().unwrap().join(hello, tx, app.now())
    };
    let (id, serial) = match joined {
        Ok(j) => j,
        Err(e) => {
            if !admitted {
                locked_out(app, ip, true);
                tokio::time::sleep(Duration::from_millis(700)).await;
            }
            let _ = socket.send(Message::Text(bye(&e).into())).await;
            let _ = socket.send(Message::Close(None)).await;
            return;
        }
    };

    let (mut out, mut inp) = socket.split();
    let writer = async {
        let mut ping = tokio::time::interval(Duration::from_secs(15));
        loop {
            let m = tokio::select! {
                m = rx.recv() => match m {
                    Some(m) => Message::Text(m.into()),
                    None => break, // replaced, removed or too slow
                },
                _ = ping.tick() => Message::Ping(Default::default()),
            };
            if !matches!(timeout(Duration::from_secs(20), out.send(m)).await, Ok(Ok(()))) {
                break;
            }
        }
        let _ = timeout(Duration::from_secs(2), out.send(Message::Close(None))).await;
    };
    let reader = async {
        // Browsers answer pings on their own, so silence means the connection is dead.
        while let Ok(Some(Ok(m))) = timeout(Duration::from_secs(45), inp.next()).await {
            match m {
                Message::Text(t) => {
                    if let Ok(r) = serde_json::from_str::<Request>(&t) {
                        app.table.lock().unwrap().handle(id, serial, r, app.now());
                    }
                    // Nobody clicks this fast; it keeps a flood from hogging the table.
                    tokio::time::sleep(Duration::from_millis(30)).await;
                }
                Message::Close(_) => break,
                _ => {}
            }
        }
    };
    tokio::select! { _ = writer => {}, _ = reader => {} }
    app.table.lock().unwrap().drop_link(id, serial, app.now());
}
