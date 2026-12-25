# One Concept

**Learn one new concept every day.**

One Concept is a [Coding Moves Product](https://codingmoves.com/products/).

> One day. One concept. One small step forward.

One Concept sends you a single, carefully chosen technical concept each day —
AI, software engineering, computer science, mathematics, Linux — written in
two or three plain sentences with one concrete example. Read it in thirty
seconds, mark it learned, keep your streak alive.

## Install (Android)

**[Download the APK](https://github.com/Coding-Moves/one-concept/releases/download/apk-latest/one-concept.apk)** —
open on your phone, install, sign in, allow notifications.

This is the production build: it updates **only on a release to `main`**, over the
air, so day-to-day work on `develop` never touches an installed app. The link is
stable — it always serves the current installable APK. You only reinstall from it
when a release is **native** (a `runtimeVersion` change); a JS-only release
arrives over the air with no reinstall. The `Release APK` workflow keeps this
link's build current automatically.

## Features

- **One concept a day** — never repeated, drawn from the topics you follow
- **Human-sounding lessons** — short, plain, concrete; validated before publishing
- **Reminders that stop** — up to three a day, in your timezone, silent once you've learned
- **Streaks and history** — your personal knowledge record, synced across devices
- **Self-running** — content generates nightly; the app updates itself on every merge

## Documentation

- [Android first run](docs/ANDROID_FIRST_RUN.md) — install, account, daily learning, reminders, and update help
- [Architecture](docs/ARCHITECTURE.md) — how the pieces fit, selection, reminders, security
- [Roadmap](docs/ROADMAP.md) — shipped phases and what's next
- [Backend](backend/README.md) — API endpoints, auth, running locally
- [Email templates](docs/EMAIL_TEMPLATES.md) — branded Supabase emails and installation
- [Deployment](mobile/DEPLOYMENT.md) — EAS builds, OTA updates, release runbook
- [Multilingual content architecture](docs/multilingual-content/README.md) — future localization and language-course design

## Contributing

The best way to help is to **open an issue** — feedback, bug reports, and
suggestions all shape the project. We build it as a small team and don't
generally take outside pull requests. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE) — you're free to use, run locally, modify, and redistribute the
code. See [CONTRIBUTING.md](CONTRIBUTING.md) for how to contribute.

---

> **You don't need to learn everything today. You just need to learn something today.**
