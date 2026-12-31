# The engine's bench

A small app that times the engine in JavaScript, which the app has, against the one in Rust (`packages/plume-rs`), which no app
has: starting it, opening a shared page, a letter, someone else's letter, Return, a paste of 2,000 lines, and memory, on pages of
100, 1,000 and 5,000 blocks. No view: only the engine and its text are timed. One engine runs in a process, so that memory is
its own.

`./build.sh` runs both on a simulator. Its numbers are the computer's: it shows that the bench works, no more.

## On a phone

Once, on the Mac: `rustup target add aarch64-apple-ios aarch64-apple-ios-sim`, `brew install xcodegen`, and an Apple ID of the
team in Xcode, Settings, Accounts.

1. In this folder: `./build.sh phone`. It ends with the path of a project; open that in Xcode.
2. Connect the phone with a cable and unlock it. If Xcode asks for it: Settings, Privacy & Security, Developer Mode, on, and
   restart the phone. Choose the phone at the top of the window and press Run (⌘R). The app, "PlumeBench", opens on the phone.
3. Take the cable out. Low Power Mode off, over half a battery, other apps closed, the phone cool. **Swipe the app away and open
   it from its icon**, so that nothing of Xcode is in it.
4. Tap **JavaScript** and wait until it says that it is done; leave the screen on. Swipe the app away and open it again. The same
   with **Rust**, **Rust** again and **JavaScript** again, with a minute between.
5. Tap **Copy** and send the text. Delete the app when you are done.

What counts is the time and not how many times faster: a screen shows a new picture every 16.7 ms, on some phones every 8.3.
Under that nobody sees a letter come late.
