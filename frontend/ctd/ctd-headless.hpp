/******************************************************************************
    CTD OBS: headless mode, for CTD OBS Server (docs/ctd/headless.md, server/).

    Turned on by --ctd-headless or the environment variable CTD_OBS_HEADLESS=1. Nobody sits at a headless CTD OBS,
    so it never waits for an answer: no splash, first-run welcome, setup wizard, update check, crash prompt, stock
    plugins notice or missing files dialog; the main window starts minimized; and a watchdog answers any modal
    window that still opens (a QMessageBox with its escape/default button, a QDialog with reject()) and logs it.
    Without the flag nothing here changes how CTD OBS behaves.

    This program is free software: you can redistribute it and/or modify
    it under the terms of the GNU General Public License as published by
    the Free Software Foundation, either version 2 of the License, or
    (at your option) any later version.
******************************************************************************/

#pragma once

/* Called once from main() while reading the command line (before the QApplication exists): flag is true when
 * --ctd-headless was given. Also reads CTD_OBS_HEADLESS and CTD_OBS_SUPERVISED (Relay Pro's supervised mode). */
void CtdHeadlessInit(bool flag);

/* True in headless mode */
bool CtdHeadless();

/* CTD_OBS_BROWSER_GPU=1: keep the browser source's hardware acceleration in headless mode (a GPU is passed in) */
bool CtdHeadlessBrowserGpu();

/* Starts the modal-window watchdog (UI thread, after the QApplication exists; once). Does nothing unless headless. */
void CtdHeadlessStartWatchdog();

/* Headless mode: saves the scene collection after changes made over obs-websocket, so a crash, an OOM kill or a power cut
 * loses at most the last seconds. OBS itself saves only when scenes or items are added, removed or reordered. Registers
 * "void ctd_show_changed()", which the server's obs-websocket calls after every request that isn't only a read
 * (server/patches/obs-websocket-changes.patch). Before the modules load; once. Does nothing unless headless. */
void CtdHeadlessSaveChanges();

class QWidget;
/* Shows the main window at startup: minimized in headless mode, as usual otherwise */
void CtdShowMainWindow(QWidget *window);

/* Quits for SIGTERM in headless mode (UI thread): stops streaming, recording, the replay buffer and the virtual
 * camera, waits until they have stopped (at most 15 s), saves, and closes the main window as SIGINT does. Stopping
 * the outputs first matters: a plugin still holding a running output when modules unload can hang the shutdown. */
void CtdHeadlessQuit();
