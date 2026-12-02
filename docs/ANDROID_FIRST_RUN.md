# Android first run

One Concept is currently available for Android through the
[official APK release](https://github.com/Coding-Moves/one-concept/releases/download/apk-latest/one-concept.apk).
There is no Play Store, iOS, or web-app listing to use as an alternative install
route.

## Install and sign in

1. Download the APK on your Android device and approve the system install
   prompt if Android asks for permission to install it.
2. Open One Concept and create an account or sign in.
3. If you create an account, confirm the email sent to you before signing in.
   Your sign-in email is account information; do not share it in a public
   support issue.
4. Choose topics and read today's concept. Completing a concept updates your
   personal streak and history.

## Reminders and learning timezone

One Concept stores a learning timezone for your account. Daily lesson timing,
streak boundaries, and reminder times use that timezone rather than relying
only on the current device clock.

In Profile, turn on Daily reminders and select the available times. Android
must allow notifications for a reminder to arrive. The app may save your
preference even when a device cannot register for push delivery; in that case,
check notification permission and internet access, then use the retry control
in Profile. Weekly quiz alerts require Daily reminders to be on.

Push notifications work best on a supported physical device. They are a
reminder, not a guarantee of delivery: phone battery settings, connectivity,
and notification permissions can prevent a message from arriving.

## Updates and reinstalling

The APK link always points to the current production Android build. Normal
JavaScript/UI updates can arrive over the air after a production release, so a
reinstall is not normally needed. Reinstall from the APK link when a release
changes the app's native runtime, or when the app itself tells you an update
requires it.

Do not install APKs from unofficial mirrors. If an install fails, download the
current APK again from the official link, confirm there is enough device space,
and check Android's install-permission message.

## Support and privacy

For bugs, feedback, or suggestions, open an
[issue](https://github.com/Coding-Moves/one-concept/issues). Remove account
details, access tokens, and other private information before posting. For
development and release details, see [mobile deployment](../mobile/DEPLOYMENT.md)
and the [architecture guide](ARCHITECTURE.md).
