# Battery Watch

**English** · [Русский](README.ru.md)

A GNOME Shell panel widget for Ubuntu laptops. It shows how much power your
laptop draws, how long the battery lasts, and which apps use the most energy,
in plain language.

![Battery Watch menu](docs/screenshot.png)

## Features

- **Live power draw on the panel**, on battery and on mains power.
- **Time left**, based on the average draw over the last minute.
- **Top energy users.** Processes are grouped into apps, with an estimate in
  watts and the extra battery time you get by closing each one.
- **Action buttons.** *Close* closes windows the normal way, *Quit* ends an app
  that runs without windows, *Stop* stops Docker containers. Each button asks
  for a second click.
- **Quick savings:** a Power Saver switch and a button that dims the screen.
- **Daily history:** average draw on battery and kWh taken from the wall.
- **Light on resources:** sensors are read every 5 seconds (about 0.05% of one
  CPU core on the test laptop), and apps are scanned only while the menu is open.
- **Private:** no data leaves your computer.

## Languages

The widget follows your system language: English, Chinese (Simplified), French,
German, Italian, Japanese, Polish, Portuguese (Brazil), Russian, Spanish,
Turkish and Ukrainian. Other languages get English. GNOME loads a translation
when the GNOME language pack for that language is installed.

The translations are made with the help of AI, so corrections from native
speakers are very welcome: edit `po/<language>.po`, or copy
`po/battery-watch.pot` to start a new language.

## Install

You need Ubuntu 23.10 or newer with GNOME 45–49. Battery Watch is tested on
Ubuntu 24.04 with GNOME 46.

Run one command in a terminal. It downloads the latest release, installs it with
`apt` and turns the widget on. The same command updates Battery Watch:

    wget -qO- https://raw.githubusercontent.com/Atelay/battery-watch/main/install.sh | sh

Then log out and log in again, and the widget appears on the panel. On X11 there
is a quicker way that keeps your apps open: press Alt+F2, type `r` and press
Enter.

GNOME Shell looks for new extensions when it starts, which is why this step is
needed. Extensions from extensions.gnome.org are loaded by GNOME Shell itself;
Battery Watch comes as a package because it includes a system service.

### Install from a file

Download the `.deb` file from the
[latest release](https://github.com/Atelay/battery-watch/releases/latest), run in
the download folder, then log out and log in again:

    sudo apt install ./battery-watch_*_all.deb

To turn the widget on by hand:

    gnome-extensions enable battery-watch@battery-watch

## Remove

    sudo apt purge battery-watch

`purge` also deletes the collected statistics. Use `remove` to keep them.

## How accurate is it?

| Value | Source |
| --- | --- |
| Draw on battery | Measured by the battery itself |
| CPU and integrated GPU | Measured by the processor's energy counters (RAPL) |
| Draw on mains power | Estimate: processor power plus the "screen and the rest" share learned on battery |
| Power from the wall | Estimate: draw plus charging, assuming an 88% efficient adapter |
| Power per app | Estimate: each app's share of CPU and GPU load |

**Run on battery for 5 minutes after installing.** That is how the widget
learns the "screen and the rest" share of your laptop. Until then the mains
estimate is marked as rough.

Good to know:

- External monitors with their own power supply and discrete GPUs are outside
  the mains estimate. For exact wall power use a plug-in power meter.
- A browser is one row, with all its tabs together.
- Commands started from a terminal count towards that terminal.
- On computers without energy counters, apps get a level (*high*, *moderate*,
  *low*) instead of watts.

## How it works

| Part | Role |
| --- | --- |
| `battery-watch.service` | Reads the sensors every 5 seconds. It runs as root because the kernel reserves the processor's energy counters for root. It has no network access and publishes only rounded 5-second averages. |
| `battery-watch-scan` | Estimates power per app while the menu is open. It runs as your user. |
| GNOME Shell extension | Shows the result on the panel. |

See the app list in a terminal:

    /usr/lib/battery-watch/battery-watch-scan --text

If the widget has no data, check the service:

    systemctl status battery-watch

## Development

`./build.sh` runs the tests, compiles the translations and builds the package in
`dist/`. It needs Python 3 and `dpkg-deb`; Node.js is optional and runs the formatting tests.

`tools/brightness-test.py` measures how many watts your screen takes at
different brightness levels.

Bug reports, test results from other laptops and pull requests are welcome.
Code comments and commit messages are written in English.

To publish a release, update `version-name` in `extension/metadata.json` and
`docs/release-notes.md`, then push a matching tag such as `v1.1.0`. GitHub
Actions runs the tests, builds the package and attaches it to the release.

## About AI

This project is written with the help of AI (Claude Code). The code is covered
by automated tests and tried on one laptop, so feedback from other hardware is
especially valuable.

## License

[MIT](LICENSE)
