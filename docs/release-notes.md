A GNOME panel widget that shows how much power your laptop draws, how long the
battery lasts and which apps use the most energy.

## Highlights

- **Energy history.** An interactive chart shows the power draw of every minute.
  Find a spike, click it and see which apps are behind it.
- **Light recording.** One reading a minute takes about 0.07% of one CPU core and
  7 MB of memory on the test laptop.
- **Your data, your rules.** Records stay on your computer and are deleted
  automatically after 1 to 30 days. Recording can be turned off, and a button
  opens the log folder.
- **Smoother interface.** Number and date formatters are reused.

![Energy history](https://raw.githubusercontent.com/Atelay/battery-watch/v1.3.0/docs/history.png)

*The picture shows sample data.*

## Install or update

    wget -qO- https://raw.githubusercontent.com/Atelay/battery-watch/main/install.sh | sh

Or download the `.deb` file below and run in the download folder:

    sudo apt install ./battery-watch_1.3.0_all.deb

Log out and log in again, and the widget appears on the panel. Run on battery
for 5 minutes to refine the mains power estimate.

Requires Ubuntu 23.10 or newer with GNOME 45–49. Tested on Ubuntu 24.04 with
GNOME 46. The package installs a small system service that runs as root to read
the processor's energy counters; it has no network access.

This project is written with the help of AI (Claude Code). Feedback from other
laptops is very welcome in Issues.
