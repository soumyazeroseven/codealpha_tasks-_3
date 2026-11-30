const http = require("node:http");
const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");

const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = process.env.TEAMFLOW_DATA_DIR || path.join(__dirname, "data");
const DATA_FILE = path.join(DATA_DIR, "store.json");
const SESSION_COOKIE = "teamflow_session";
const sessions = new Map();
const webSocketClients = new Map();
const staticFiles = new Set(["/index.html", "/styles.css", "/app.js"]);

const mimeTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

function makeId() {
  return crypto.randomUUID();
}

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return { salt, hash };
}

function passwordMatches(password, user) {
  const attempted = crypto.scryptSync(password, user.passwordSalt, 64);
  const expected = Buffer.from(user.passwordHash, "hex");
  return attempted.length === expected.length && crypto.timingSafeEqual(attempted, expected);
}

function demoStore() {
  const now = new Date().toISOString();
  const credentials = hashPassword(crypto.randomBytes(24).toString("hex"));
  const demo = {
    id: "demo-user",
    name: "Alex Morgan",
    email: "alex@teamflow.demo",
    passwordSalt: credentials.salt,
    passwordHash: credentials.hash,
  };
  const projectId = "demo-project";
  const tasks = [
    { id: "task-1", projectId, title: "Map out the onboarding journey", description: "Outline the key steps from first visit to activation.", status: "done", priority: "High", assigneeId: demo.id, dueDate: "2026-12-03", createdAt: now },
    { id: "task-2", projectId, title: "Explore visual directions", description: "Collect references and turn them into three clear design directions.", status: "done", priority: "Medium", assigneeId: demo.id, dueDate: "2026-12-05", createdAt: now },
    { id: "task-3", projectId, title: "Build the welcome screen", description: "Create a warm first-run experience that makes the next step obvious.", status: "inprogress", priority: "High", assigneeId: demo.id, dueDate: "2026-12-08", createdAt: now },
    { id: "task-4", projectId, title: "Review component library", description: "Check typography, buttons, and form fields for consistency.", status: "inprogress", priority: "Low", assigneeId: null, dueDate: "2026-12-11", createdAt: now },
    { id: "task-5", projectId, title: "Prepare launch checklist", description: "Gather the final QA and release steps in one place.", status: "todo", priority: "Medium", assigneeId: null, dueDate: "2026-12-15", createdAt: now },
    { id: "task-6", projectId, title: "Write product update", description: "Share what changed and what the team should look out for.", status: "todo", priority: "Low", assigneeId: demo.id, dueDate: "2026-12-18", createdAt: now },
  ];
  return {
    users: [demo],
    projects: [{ id: projectId, name: "Website redesign", description: "A thoughtful refresh of our digital front door.", color: "#7868e6", ownerId: demo.id, memberIds: [demo.id], createdAt: now }],
    tasks,
    comments: [
      { id: "comment-1", taskId: "task-3", userId: demo.id, body: "The first draft is ready for a look.", createdAt: now },
      { id: "comment-2", taskId: "task-3", userId: demo.id, body: "Keeping the layout simple so the value comes through.", createdAt: now },
    ],
  };
}

let store;
let saveQueue = Promise.resolve();

async function saveStore() {
  const snapshot = JSON.stringify(store, null, 2);
  saveQueue = saveQueue.then(async () => {
    const tempFile = `${DATA_FILE}.${process.pid}.${makeId()}.tmp`;
    await fs.writeFile(tempFile, snapshot, { mode: 0o600 });
    await fs.rename(tempFile, DATA_FILE);
  });
  await saveQueue;
}

async function loadStore() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  try {
    store = JSON.parse(await fs.readFile(DATA_FILE, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    store = demoStore();
    await saveStore();
  }
  let migrated = false;
  for (const user of store.users) {
    if (!user.passwordSalt && user.salt && user.hash) {
      user.passwordSalt = user.salt;
      user.passwordHash = user.hash;
      delete user.salt;
      delete user.hash;
      migrated = true;
    }
  }
  if (migrated) await saveStore();
}

function parseCookies(header = "") {
  return Object.fromEntries(header.split(";").map((part) => {
    const index = part.indexOf("=");
    return index < 0 ? ["", ""] : [part.slice(0, index).trim(), part.slice(index + 1).trim()];
  }).filter(([key]) => key));
}

function sendJson(res, status, value, headers = {}) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers });
  res.end(JSON.stringify(value));
}

function fail(res, status, message) {
  sendJson(res, status, { error: message });
}

async function readJson(req) {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 1_000_000) {
      const error = new Error("Request body is too large.");
      error.status = 413;
      throw error;
    }
  }
  if (!body) return {};
  try {
    return JSON.parse(body);
  } catch {
    const error = new Error("Request body must be valid JSON.");
    error.status = 400;
    throw error;
  }
}

function currentUser(req) {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  const session = token && sessions.get(token);
  if (!session || session.expiresAt < Date.now()) {
    if (token) sessions.delete(token);
    return null;
  }
  return store.users.find((user) => user.id === session.userId) || null;
}

function publicUser(user) {
  return { id: user.id, name: user.name, email: user.email };
}

function projectForUser(projectId, user) {
  return store.projects.find((project) => project.id === projectId && project.memberIds.includes(user.id));
}

function issueSession(res, user) {
  const token = crypto.randomBytes(32).toString("hex");
  sessions.set(token, { userId: user.id, expiresAt: Date.now() + 7 * 24 * 60 * 60 * 1000 });
  res.setHeader("Set-Cookie", `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=604800${process.env.NODE_ENV === "production" ? "; Secure" : ""}`);
}

function broadcast(userIds, event) {
  const payload = JSON.stringify(event);
  for (const userId of userIds) {
    for (const socket of webSocketClients.get(userId) || []) {
      socket.write(webSocketFrame(payload));
    }
  }
}

function webSocketFrame(text) {
  const data = Buffer.from(text);
  if (data.length < 126) return Buffer.concat([Buffer.from([0x81, data.length]), data]);
  if (data.length < 65536) {
    const header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(data.length, 2);
    return Buffer.concat([header, data]);
  }
  const header = Buffer.alloc(10);
  header[0] = 0x81;
  header[1] = 127;
  header.writeBigUInt64BE(BigInt(data.length), 2);
  return Buffer.concat([header, data]);
}

function addToSetMap(map, key, value) {
  if (!map.has(key)) map.set(key, new Set());
  map.get(key).add(value);
}

function removeFromSetMap(map, key, value) {
  const clients = map.get(key);
  if (!clients) return;
  clients.delete(value);
  if (!clients.size) map.delete(key);
}

async function handleApi(req, res, url) {
  const route = url.pathname;
  const method = req.method;

  if (method === "POST" && route === "/api/auth/demo") {
    let user = store.users.find((item) => item.email === "alex@teamflow.demo");
    if (!user) {
      const fresh = demoStore();
      user = fresh.users[0];
      store.users.push(user);
      store.projects.push(...fresh.projects);
      store.tasks.push(...fresh.tasks);
      store.comments.push(...fresh.comments);
      await saveStore();
    }
    issueSession(res, user);
    return sendJson(res, 200, { user: publicUser(user) });
  }

  if (method === "POST" && route === "/api/auth/register") {
    const body = await readJson(req);
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const password = typeof body.password === "string" ? body.password : "";
    if (name.length < 2 || name.length > 60) return fail(res, 400, "Name must be between 2 and 60 characters.");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail(res, 400, "Enter a valid email address.");
    if (password.length < 8 || password.length > 128) return fail(res, 400, "Password must be at least 8 characters.");
    if (store.users.some((user) => user.email === email)) return fail(res, 409, "An account with that email already exists.");
    const credentials = hashPassword(password);
    const user = { id: makeId(), name, email, passwordSalt: credentials.salt, passwordHash: credentials.hash };
    const now = new Date().toISOString();
    const project = { id: makeId(), name: "My first project", description: "A shared space to get great work done.", color: "#7868e6", ownerId: user.id, memberIds: [user.id], createdAt: now };
    store.users.push(user);
    store.projects.push(project);
    await saveStore();
    issueSession(res, user);
    return sendJson(res, 201, { user: publicUser(user) });
  }

  if (method === "POST" && route === "/api/auth/login") {
    const body = await readJson(req);
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const password = typeof body.password === "string" ? body.password : "";
    const user = store.users.find((item) => item.email === email);
    if (!user || !passwordMatches(password, user)) return fail(res, 401, "Email or password is incorrect.");
    issueSession(res, user);
    return sendJson(res, 200, { user: publicUser(user) });
  }

  const user = currentUser(req);
  if (method === "GET" && route === "/api/auth/me") {
    return user ? sendJson(res, 200, { user: publicUser(user) }) : fail(res, 401, "Please sign in.");
  }
  if (!user) return fail(res, 401, "Please sign in.");

  if (method === "POST" && route === "/api/auth/logout") {
    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    if (token) sessions.delete(token);
    res.setHeader("Set-Cookie", `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
    return sendJson(res, 200, { ok: true });
  }

  if (method === "GET" && route === "/api/projects") {
    const projects = store.projects.filter((project) => project.memberIds.includes(user.id));
    return sendJson(res, 200, { projects });
  }

  if (method === "POST" && route === "/api/projects") {
    const body = await readJson(req);
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name || name.length > 80) return fail(res, 400, "Project name must be between 1 and 80 characters.");
    const project = {
      id: makeId(), name,
      description: typeof body.description === "string" ? body.description.trim().slice(0, 300) : "",
      color: ["#7868e6", "#f0a36b", "#5aa58c", "#e27b86", "#5f8ee4"][store.projects.length % 5],
      ownerId: user.id, memberIds: [user.id], createdAt: new Date().toISOString(),
    };
    store.projects.push(project);
    await saveStore();
    broadcast(project.memberIds, { type: "project.created", projectId: project.id });
    return sendJson(res, 201, { project });
  }

  const projectMembersRoute = route.match(/^\/api\/projects\/([^/]+)\/members$/);
  if (projectMembersRoute && method === "POST") {
    const project = projectForUser(projectMembersRoute[1], user);
    if (!project) return fail(res, 404, "Project not found.");
    const body = await readJson(req);
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const invitedUser = store.users.find((item) => item.email === email);
    if (!invitedUser) return fail(res, 404, "Ask your teammate to create a Teamflow account first.");
    if (project.memberIds.includes(invitedUser.id)) return fail(res, 409, "That teammate is already on this project.");
    project.memberIds.push(invitedUser.id);
    await saveStore();
    broadcast(project.memberIds, { type: "project.member_added", projectId: project.id });
    return sendJson(res, 200, { project });
  }

  if (method === "GET" && route === "/api/users") {
    const members = new Set(store.projects.filter((project) => project.memberIds.includes(user.id)).flatMap((project) => project.memberIds));
    return sendJson(res, 200, { users: store.users.filter((item) => members.has(item.id)).map(publicUser) });
  }

  if (route === "/api/tasks") {
    if (method === "GET") {
      const projectId = url.searchParams.get("projectId");
      if (projectId && !projectForUser(projectId, user)) return fail(res, 404, "Project not found.");
      const projects = store.projects.filter((project) => project.memberIds.includes(user.id)).map((project) => project.id);
      const tasks = store.tasks.filter((task) => projects.includes(task.projectId) && (!projectId || task.projectId === projectId))
        .map((task) => ({ ...task, commentCount: store.comments.filter((comment) => comment.taskId === task.id).length }));
      return sendJson(res, 200, { tasks });
    }
    if (method === "POST") {
      const body = await readJson(req);
      const project = projectForUser(body.projectId, user);
      if (!project) return fail(res, 404, "Project not found.");
      const title = typeof body.title === "string" ? body.title.trim() : "";
      if (!title || title.length > 160) return fail(res, 400, "Task title must be between 1 and 160 characters.");
      const status = ["todo", "inprogress", "done"].includes(body.status) ? body.status : "todo";
      const priority = ["Low", "Medium", "High"].includes(body.priority) ? body.priority : "Medium";
      const assigneeId = body.assigneeId && project.memberIds.includes(body.assigneeId) ? body.assigneeId : null;
      const task = { id: makeId(), projectId: project.id, title, description: typeof body.description === "string" ? body.description.trim().slice(0, 3000) : "", status, priority, assigneeId, dueDate: typeof body.dueDate === "string" ? body.dueDate.slice(0, 10) : "", createdAt: new Date().toISOString() };
      store.tasks.push(task);
      await saveStore();
      broadcast(project.memberIds, { type: "task.created", projectId: project.id, taskId: task.id });
      return sendJson(res, 201, { task });
    }
  }

  const taskRoute = route.match(/^\/api\/tasks\/([^/]+)$/);
  if (taskRoute) {
    const task = store.tasks.find((item) => item.id === taskRoute[1]);
    const project = task && projectForUser(task.projectId, user);
    if (!task || !project) return fail(res, 404, "Task not found.");
    if (method === "PATCH") {
      const body = await readJson(req);
      if (body.title !== undefined) {
        if (typeof body.title !== "string" || !body.title.trim() || body.title.trim().length > 160) return fail(res, 400, "Task title must be between 1 and 160 characters.");
        task.title = body.title.trim();
      }
      if (body.description !== undefined) task.description = typeof body.description === "string" ? body.description.trim().slice(0, 3000) : "";
      if (body.status !== undefined) {
        if (!["todo", "inprogress", "done"].includes(body.status)) return fail(res, 400, "Choose a valid task status.");
        task.status = body.status;
      }
      if (body.priority !== undefined) {
        if (!["Low", "Medium", "High"].includes(body.priority)) return fail(res, 400, "Choose a valid task priority.");
        task.priority = body.priority;
      }
      if (body.assigneeId !== undefined) {
        if (body.assigneeId && !project.memberIds.includes(body.assigneeId)) return fail(res, 400, "Assignee must belong to this project.");
        task.assigneeId = body.assigneeId || null;
      }
      if (body.dueDate !== undefined) task.dueDate = typeof body.dueDate === "string" ? body.dueDate.slice(0, 10) : "";
      await saveStore();
      broadcast(project.memberIds, { type: "task.updated", projectId: project.id, taskId: task.id });
      return sendJson(res, 200, { task });
    }
    if (method === "DELETE") {
      store.tasks = store.tasks.filter((item) => item.id !== task.id);
      store.comments = store.comments.filter((comment) => comment.taskId !== task.id);
      await saveStore();
      broadcast(project.memberIds, { type: "task.deleted", projectId: project.id, taskId: task.id });
      return sendJson(res, 200, { ok: true });
    }
  }

  const commentsRoute = route.match(/^\/api\/tasks\/([^/]+)\/comments$/);
  if (commentsRoute) {
    const task = store.tasks.find((item) => item.id === commentsRoute[1]);
    const project = task && projectForUser(task.projectId, user);
    if (!task || !project) return fail(res, 404, "Task not found.");
    if (method === "GET") {
      const comments = store.comments.filter((comment) => comment.taskId === task.id).map((comment) => ({
        ...comment,
        user: publicUser(store.users.find((item) => item.id === comment.userId)),
      }));
      return sendJson(res, 200, { comments });
    }
    if (method === "POST") {
      const body = await readJson(req);
      const text = typeof body.body === "string" ? body.body.trim() : "";
      if (!text || text.length > 2000) return fail(res, 400, "Comment must be between 1 and 2,000 characters.");
      const comment = { id: makeId(), taskId: task.id, userId: user.id, body: text, createdAt: new Date().toISOString() };
      store.comments.push(comment);
      await saveStore();
      broadcast(project.memberIds, { type: "comment.created", projectId: project.id, taskId: task.id });
      return sendJson(res, 201, { comment: { ...comment, user: publicUser(user) } });
    }
  }

  return fail(res, 404, "Not found.");
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  if (url.pathname.startsWith("/api/")) {
    try {
      const origin = req.headers.origin;
      if (origin && new URL(origin).host !== req.headers.host) return fail(res, 403, "Cross-origin requests are not allowed.");
      await handleApi(req, res, url);
    } catch (error) {
      if (res.headersSent) {
        res.destroy(error);
      } else {
        fail(res, error.status || 500, error.status ? error.message : "Something went wrong.");
        if (!error.status) console.error(error);
      }
    }
    return;
  }

  const requestedPath = url.pathname === "/" ? "/index.html" : url.pathname;
  if (!staticFiles.has(requestedPath)) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    return res.end("Not found");
  }
  const filePath = path.join(__dirname, requestedPath.slice(1));
  try {
    const data = await fs.readFile(filePath);
    res.writeHead(200, { "Content-Type": mimeTypes[path.extname(filePath)] || "application/octet-stream", "X-Content-Type-Options": "nosniff" });
    res.end(data);
  } catch {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not found");
  }
});

server.on("upgrade", (req, socket) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  if (url.pathname !== "/ws" || !req.headers["sec-websocket-key"]) return socket.destroy();
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  const session = token && sessions.get(token);
  const user = session && session.expiresAt > Date.now() && store.users.find((item) => item.id === session.userId);
  if (!user) return socket.destroy();
  const accept = crypto.createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  addToSetMap(webSocketClients, user.id, socket);
  socket.on("data", (data) => {
    if ((data[0] & 0x0f) === 0x8) socket.end(Buffer.from([0x88, 0x00]));
    else if ((data[0] & 0x0f) === 0x9) socket.write(Buffer.from([0x8a, 0x00]));
  });
  socket.on("close", () => removeFromSetMap(webSocketClients, user.id, socket));
  socket.on("error", () => removeFromSetMap(webSocketClients, user.id, socket));
});

loadStore().then(() => {
  server.listen(PORT, () => console.log(`Teamflow is ready at http://localhost:${PORT}`));
}).catch((error) => {
  console.error("Could not load the project data:", error);
  process.exitCode = 1;
});
