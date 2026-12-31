<p align="center"><img src="images/logo.png" width="112" alt=""></p>
<h1 align="center">Aervell</h1>
<p align="center">A glass dock, a menu bar and live widgets for Windows 11.<br>Free and open source, with no ads and no account.</p>
<p align="center"><b><a href="https://github.com/hamudihaboob/aervell/releases/latest">Download for Windows 11</a></b></p>

![The Windows desktop with Aervell: menu bar and Island at the top, glass widgets on the wallpaper, the dock at the bottom](images/desktop.jpg)

Aervell replaces the Windows taskbar. The glass is drawn live, so the dock, menus and widgets bend whatever is behind them, moving wallpapers included.

## What you get

**Dock.** Choose the icon size and distance from the edge in Settings → Desktop & Dock. Set **Show dock** to **Smart hide** to move the dock out of the way when a window overlaps it. Move to the screen edge to bring it back.

**Dock folders.** Choose **Add folder** in Desktop & Dock. Click its dock icon to browse up to 120 items, or right-click to open it in File Explorer. Removing the shortcut leaves your files in place.

**Desktop presets.** Save a .aervell file in Settings → Desktop Presets, then preview and apply it on another desktop. It includes dock settings, menu bar settings, Island style and widget layouts. Personal content, app pins, picture paths and folder shortcuts stay local. Undo is available while you stay on the presets page.

**Menu bar.** Menus for the app in front, your tray icons, the date and the time.

**Widgets.** Clock, calendar, weather, music, reminders, notes, batteries, currencies and photos. Drag them around, resize them, and pick glass, dark or light for each one.

**Island.** Music, a timer, quick controls, downloads and your next appointment at the top of the screen. It is off at first: turn it on in Settings, Menu Bar.

![The open Island with a song playing](images/island.jpg)

**File Shelf.** With the Island enabled, drag files or folders onto it to keep up to 32 shortcuts handy across your displays. Click the folder tab to find them again. Drag an item out to copy it, or click it to show it in Explorer. Clearing the shelf leaves your files in place. The shelf empties when Aervell quits.

**Control Center.** Wi-Fi, Bluetooth, Focus, night light, brightness and sound in one place. Open **Sound → Output & mixer** to change the volume of individual apps or mute them.

![Control Center open under the menu bar](images/control.jpg)

**Window snapping.** Hold Shift while dragging a resizable window and release the mouse over a layout near the top of the display. Release Shift first to cancel. You can turn snapping off in Settings → Desktop & Dock.

**Battery Saver.** Aervell limits live glass and wallpaper sampling to 15 FPS on battery or when Windows Energy saver is on. Choose Automatic, Always or Off in Settings → General.

**Search.** Press the Windows key to find apps, files, settings and actions.

![Search showing apps](images/search.jpg)

**Screen saver.** A big clock and your music on every screen. Your PC stays unlocked while it shows. Choose **Lock PC Now** or press **Win + L** to lock Windows immediately.

![Aervell's settings window](images/settings.jpg)

<sub>The pictures show Aervell's own windows with sample content on a sample wallpaper.</sub>

## Install

1. Download `Aervell-Setup.exe` from the [latest release](https://github.com/hamudihaboob/aervell/releases/latest).
2. Open it. It installs for your account only and does not ask for administrator rights.
3. Windows may show "Windows protected your PC", because the installer is not signed yet (a certificate costs money). If you trust this page, choose **More info**, then **Run anyway**. The release lists a SHA-256 checksum, so you can check that your file is the same one.

**You need** Windows 11. A graphics card that supports WebGL draws the glass; if WebGL is unavailable or Windows transparency effects are off, Aervell uses an opaque fallback.

## Good to know

- **This is an early version.** So far it has only been tested on one PC, a desktop with two screens. Laptops, other display scaling and other setups may show problems. Please [report them](https://github.com/hamudihaboob/aervell/issues) or tell us on [Discord](https://discord.gg/awU9CXXxne).
- **Want your taskbar back?** Click the small arrow at the top right, right-click the Aervell icon and choose **Quit and restore taskbar**, or press `Ctrl + Alt + Shift + R`. Uninstalling in Windows Settings, Apps brings it back too.
- **Updates are manual.** Go to Settings → General → About and choose **Check for updates**. Download the new installer and run it. Your settings stay.
- **Report a bug** in About copies the app version, display sizes and scaling to your clipboard and opens GitHub. You decide what to paste and post.

## Privacy

Aervell has no account, no ads and no tracking. It goes online only for:

- **Weather:** the coordinates of the city you picked go to Open-Meteo.
- **Currencies:** exchange rates come from the European Central Bank.
- **Calendar:** only if you paste a calendar link, that calendar is read directly.
- **Updates:** only when you check, Aervell requests the latest public release from GitHub.

Reminders, notes and settings stay on your PC.

## Build it yourself

You need Windows 11, [Node.js](https://nodejs.org) 22 or newer, [Rust](https://rustup.rs) and the C++ build tools of Visual Studio.

```powershell
npm install
npm test
npx tauri build --no-bundle
src-tauri\target\release\glass-spike.exe
```

`glass-spike` is the app's old working name. For the installer, run `npx tauri bundle --bundles nsis --ci -c '{"bundle":{"active":true}}'` after the build. The windows are React pages in `src`, and everything that talks to Windows is Rust in `src-tauri/src`.

## Support Aervell

Aervell is free. If you like it, you can [leave a tip on Ko-fi](https://ko-fi.com/hamudihabibi). Tips are voluntary and unlock nothing.

## Credits

Weather data by [Open-Meteo.com](https://open-meteo.com), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). City list by [GeoNames](https://www.geonames.org), CC BY 4.0, shortened. Exchange rates by the [European Central Bank](https://www.ecb.europa.eu).

Parts of the widgets, glass, menus, lock screen and settings are based on [MacShell](https://github.com/0-ss/MacShell) by Rickky, MIT licence. All other open source work and its licences are in [licences.txt](src-tauri/licences.txt).

## Licence

Aervell is free software under the [GNU General Public License, version 3](LICENSE). You may use, change and share it. If you share a changed version, you have to share its source code under the same licence.

Windows is a trademark of the Microsoft group of companies. Aervell is not made or endorsed by Microsoft. Other names and logos belong to their owners.
