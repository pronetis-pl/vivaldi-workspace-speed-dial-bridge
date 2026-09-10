# Vivaldi Workspace ↔ Speed Dial Bridge

An unofficial Vivaldi UI mod that keeps Workspaces and Speed Dial groups paired by name, and makes Start Page dashboard widgets draggable and resizable.

If you like the idea that each workspace should have its own start page, this bridge makes the two features behave like one concept:

- switch a Workspace → the matching Speed Dial group becomes active
- click a Speed Dial group → the matching Workspace becomes active
- create, rename, or delete one side → the matching side is created, renamed, or removed too
- use the added `⌂` button to open the Speed Dial group for the current Workspace quickly
- drag Start Page dashboard widgets by their header
- resize dashboard widgets from the bottom-right corner

## Status

Tested on Linux with Vivaldi `7.9.3970.67`.

This is an **unsupported UI mod**. It hooks into Vivaldi internals, so a future Vivaldi update may break it or overwrite the injected files. Re-run the installer after browser updates if needed.

## Dashboard widget layout

The mod replaces Vivaldi's centered dashboard widget grid with a full-width free layout on the Speed Dial screen.

- positions and sizes snap to a 24 px grid
- layout is stored in browser `localStorage`
- layout is scoped per active Speed Dial group when Vivaldi exposes that group id
- existing widget configuration is left untouched

Drag from a widget header to move it. Use the small handle in the bottom-right corner to resize it.

## How pairing works

The bridge matches Workspaces and Speed Dial groups by name, case-insensitively.

Examples:

| Workspace | Speed Dial group |
| --- | --- |
| `Work` | `Work` |
| `[PRY] Bills` | `[PRY] Bills` |

If one side exists and the other does not, the bridge creates the missing counterpart automatically.

## Install

### 1. Clone the repository

```bash
git clone https://github.com/pronetis-pl/vivaldi-workspace-speed-dial-bridge.git
cd vivaldi-workspace-speed-dial-bridge
```

### 2. Run the installer

```bash
chmod +x install.sh uninstall.sh
./install.sh
```

The installer may ask for `sudo` because Vivaldi's UI files usually live under:

```text
/opt/vivaldi/resources/vivaldi
```

The installer does **not** restart Vivaldi.

### 3. Restart Vivaldi

After restart, the bridge should load automatically.

## Uninstall

```bash
./uninstall.sh
```

Then restart Vivaldi.

## What the installer changes

The installer:

1. copies `workspace-speeddial-bridge.js` into Vivaldi's resource directory
2. injects it into both:
   - `window.html`
   - `main.html`
3. creates one-time backups next to those files:
   - `window.html.workspace-speeddial-bridge.bak`
   - `main.html.workspace-speeddial-bridge.bak`

`uninstall.sh` restores those backups and removes the bridge script.

## Repository layout

```text
workspace-speeddial-bridge.js  Vivaldi UI mod loaded by window.html and main.html
install.sh                     idempotent installer for Vivaldi resource files
uninstall.sh                   restores the HTML backups and removes the mod file
README.md                      install, behavior, and troubleshooting notes
LICENSE                        MIT license
```

## Troubleshooting

### Nothing happens after installation

- restart Vivaldi fully
- verify that the installer targeted the correct resource directory
- if your Vivaldi installation lives elsewhere, pass a custom path:

```bash
VIVALDI_RESOURCE_DIR=/path/to/vivaldi/resources/vivaldi ./install.sh
```

### A browser update removed the mod

Vivaldi updates can replace its UI files. Run:

```bash
./install.sh
```

again after the update.

### A pair does not sync

Check that the Workspace and Speed Dial group names are identical apart from letter case.

### Widget layout did not change

- make sure Vivaldi's Dashboard is enabled on the Start Page
- restart Vivaldi after installing or updating the mod
- open a Speed Dial group that contains dashboard widgets

### Reset widget positions

Open Vivaldi DevTools for the browser UI and remove:

```js
localStorage.removeItem('workspace-speeddial-bridge.dashboard-layout.v2')
```

Then reload or restart the browser UI.

## Important notes

- Linux is the only tested platform at the moment.
- This project is not affiliated with or endorsed by Vivaldi Technologies.
- Because it relies on private Vivaldi internals, use it at your own risk.

## License

MIT
