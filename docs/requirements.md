# Requirements

## Functional Requirements

**F.R.1** : Users must be able to view their documentation inside the website.

**F.R.2** : Users must be able to import their own existing documentation (like Markdown files).

**F.R.3** : Users should be able to paste a GitHub repo URL and use an LLM API to generate documentation for it.

**F.R.4** : Users must be able to see how many tokens they have left and where their usage is going in a dashboard.

**F.R.5** : Every project must have a role-based access hierarchy (e.g., Owner, Editor, Viewer) so unauthorized users can't access or edit things they shouldn't.

**F.R.6** : The website should track changes pushed to the `main` branch and update the docs accordingly, only if the user approves/allows it.

**F.R.7** : Users can invite others to collaborate on a project using a shareable code (sent by email or shared directly).

**F.R.8** : Each user can only have a maximum of 2 active projects at a time (this includes projects they joined).

**F.R.9** : Users are limited to a maximum of 2 project deletions per month to prevent constant deleting and regenerating.

**F.R.10** : Users must be able to manually edit any part of the documentation they aren't happy with.

**F.R.11** : Users can choose which specific parts of the docs should stay automated directly from the website (for example, API docs that change often).


## Non-Functional Requirements

**N.F.R.1** : Small, targeted doc updates should finish within 10 seconds. For full-repo generation, the request shouldn't time out; it should run in the background and show progress to the user.

**N.F.R.2** : Basic actions (viewing docs, switching pages, checking the dashboard, saving edits) should respond in under 500 ms.

**N.F.R.3** : The app should stay up at least 99% of the time. If GitHub or the LLM API is down, the site should show a clear error instead of crashing or losing data.

**N.F.R.4** : Role checks must happen on the backend for every request, not just by hiding buttons on the frontend.

**N.F.R.5** : Invite codes should be random, expire after a set time (like 48 hours), be revocable, and be rate-limited so people can't guess them.

**N.F.R.6** : All connections must use HTTPS, and secrets (API keys, OAuth tokens, passwords) should be stored safely on the server and never sent to the browser.

**N.F.R.7** : Imported files should be checked for allowed file types and size limits. Any rendered Markdown/HTML (imported, generated, or manually edited) must be sanitized so malicious scripts can't run.

**N.F.R.8** : Project limits (2 active), deletion limits (2 max), and token deductions have to be enforced atomically on the server so spamming clicks or parallel requests can't bypass them. Every LLM call should log the exact tokens used for that project.

**N.F.R.9** : Automatic updates from `main` should never silently overwrite manual edits or sections set to manual. Keep previous versions or show a diff before applying changes.

**N.F.R.10** : Handling GitHub webhook/change events must be safe against duplicates, so the same push doesn't trigger two updates or charge tokens twice.

**N.F.R.11** : Calls to the LLM and GitHub APIs need timeouts, limited retries, and per-request token caps so a stuck call doesn't hang the app or burn through a user's quota.

**N.F.R.12** : The site should work properly on both desktop and mobile screens, with clear loading/error states and logs for important actions (logins, invites, deletions, token usage).
