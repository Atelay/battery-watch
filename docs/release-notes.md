A GNOME panel widget that shows how much power your laptop draws, how long the
battery lasts and which apps use the most energy.

## Highlights

- **One-command install and update** with `install.sh`.
- **Ready at the next GNOME Shell start.** The installer turns the widget on
  right away, so on X11 a quick restart of GNOME Shell (Alt+F2, `r`, Enter) is
  enough and your apps stay open.
- **English code comments** for contributors from any country.

## Install or update

    wget -qO- https://raw.githubusercontent.com/Atelay/battery-watch/main/install.sh | sh

Or download the `.deb` file below and run in the download folder:

    sudo apt install ./battery-watch_1.2.0_all.deb

Log out and log in again, and the widget appears on the panel. Run on battery
for 5 minutes to refine the mains power estimate.

Requires Ubuntu 23.10 or newer with GNOME 45–49. Tested on Ubuntu 24.04 with
GNOME 46. The package installs a small system service that runs as root to read
the processor's energy counters; it has no network access.

This project is written with the help of AI (Claude Code). Feedback from other
laptops is very welcome in Issues.
