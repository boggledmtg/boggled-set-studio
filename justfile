set windows-shell := ["cmd.exe", "/c"]

# Install frontend dependencies and build the editor and its local server.
build:
    npm --prefix web ci
    npm --prefix web run build
    cargo build --locked -p boggled -p boggled-desktop

# Launch the built desktop editor in the background.
start:
    node web/scripts/desktop.mjs start

# Stop this checkout's desktop editor and local server.
stop:
    node web/scripts/desktop.mjs stop
