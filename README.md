# Teamflow

A lightweight collaborative project board with account registration, project membership, task assignments, comments, and live updates.

## Run locally

Requires Node.js 20 or newer. No package installation is needed.

```sh
npm start
```

Open [http://localhost:3000](http://localhost:3000). Data is saved to `data/store.json` and created on first launch.

Choose **Explore the demo workspace** to try the seeded board, or register an account. To collaborate, teammates create accounts first; a project member can then invite them by email from **Invite** or **Share**. Sessions use an HTTP-only cookie and expire after seven days.

## Included

- Create an account, sign in/out, and open a demo workspace.
- Create projects, invite existing members, assign tasks, set status/priority/due dates, and comment.
- Move tasks between board columns with drag and drop; switch to a list, filter priorities, sort, or search.
- Real-time cross-session updates over WebSockets.
- Persist application data locally without an external database or runtime dependencies.

The demo data is generated locally when the data file does not exist. Remove `data/store.json` while the server is stopped to restore the demo workspace.
