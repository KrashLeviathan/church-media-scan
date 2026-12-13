# Notes for Claude

See README.md for the architecture, privacy model and commands. A few working rules on top of it:

## Screenshots when a feature is done

When you finish a feature or any change to the interface, take screenshots of every new or changed
screen and step of the workflow, and send them to the user (SendUserFile) so they can review the
change without running the app. Cover:

- each new or changed page and state: empty, loading where it lingers, filled, errors
  (e.g. an expired link), signed out and signed in where they differ;
- the workflow end to end, one shot per step;
- a phone width (the e2e tests use Pixel 7), plus a desktop width when the layout differs there.

How: drive the real built app on the emulators with Playwright, as the e2e tests do (fake the AI
providers with `page.route`, see `e2e/scan.spec.ts`). Put a throwaway spec and config in a temporary
folder in the repo, run it with
`npx firebase emulators:exec --project demo-church-media-scan --only functions,hosting,auth,firestore "npx playwright test --config <folder>/pw.config.ts"`
after `npm run build`, write the images to the scratchpad, and delete the folder afterwards. Use
`deviceScaleFactor: 2` for screenshots the user will see, and `animations: "disabled"` (cards fade in,
so a shot taken too early looks washed out). Look at every image before sending it. Don't commit
screenshots.

## Environment

- In cloud sessions, launch Chromium with `executablePath: "/opt/pw-browsers/chromium"`, or set
  `CHROMIUM_PATH=/opt/pw-browsers/chromium` for `npm run test:emulators`.
- Run `npm run lint`, `npm run test:unit` and `npm run test:emulators` before you call a change done.
