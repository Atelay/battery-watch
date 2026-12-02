A GNOME panel widget that shows how much power your laptop draws, how long the
battery lasts and which apps use the most energy.

## Highlights

- **Your language.** The widget follows the system language: English, Chinese
  (Simplified), French, German, Italian, Japanese, Polish, Portuguese (Brazil),
  Russian, Spanish, Turkish and Ukrainian.
- **English documentation** with a screenshot and an explanation of how accurate
  each value is.
- **MIT license.**

## Install

Download the `.deb` file below, then run in the download folder:

    sudo apt install ./battery-watch_1.1.0_all.deb

Log out and log in again, and the widget appears on the panel. Run on battery
for 5 minutes to refine the mains power estimate.

Requires Ubuntu 23.10 or newer with GNOME 45–49. Tested on Ubuntu 24.04 with
GNOME 46. The package installs a small system service that runs as root to read
the processor's energy counters; it has no network access.

This project is written with the help of AI (Claude Code). Feedback from other
laptops is very welcome in Issues.
