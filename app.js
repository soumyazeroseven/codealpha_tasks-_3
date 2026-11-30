const state = {
  user: null,
  projects: [],
  tasks: [],
  users: [],
  selectedProjectId: null,
  boardView: "board",
  pageView: "board",
  priorities: [],
  sort: "default",
  socket: null,
  activeTaskId: null,
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const elements = {
  auth: $("#auth-screen"),
  shell: $("#app-shell"),
  form: $("#auth-form"),
  title: $("#auth-title"),
  nameField: $("#name-field"),
  submit: $("#auth-submit"),
  switchCopy: $("#auth-switch-copy"),
  switch: $("#auth-switch"),
  error: $("#auth-error"),
  board: $("#board"),
  projectList: $("#project-list"),
  modalRoot: $("#modal-root"),
};
let isRegister = false;
let refreshTimer;

function escapeHtml(value = "") {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

function initials(name = "") {
  return name.trim().split(/\s+/).slice(0, 2).map((part) => part[0] || "").join("").toUpperCase() || "?";
}

function avatarClass(userId = "") {
  const classes = ["avatar-purple", "avatar-peach", "avatar-green", "avatar-blue"];
  let score = 0;
  for (const char of userId) score = (score + char.charCodeAt(0)) % classes.length;
  return classes[score];
}

function showToast(message, type = "success") {
  const toast = document.createElement("div");
  toast.className = `toast${type === "error" ? " error" : ""}`;
  toast.textContent = message;
  $("#toast-region").append(toast);
  window.setTimeout(() => toast.remove(), 3400);
}

async function api(url, options = {}) {
  const response = await fetch(url, {
    credentials: "same-origin",
    ...options,
    headers: { ...(options.body ? { "Content-Type": "application/json" } : {}), ...options.headers },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Something went wrong. Please try again.");
  return data;
}

function selectedProject() {
  return state.projects.find((project) => project.id === state.selectedProjectId);
}

function projectTasks() {
  return state.tasks.filter((task) => task.projectId === state.selectedProjectId);
}

async function loadWorkspace() {
  const [projectData, taskData, userData] = await Promise.all([
    api("/api/projects"),
    api("/api/tasks"),
    api("/api/users"),
  ]);
  state.projects = projectData.projects;
  state.tasks = taskData.tasks;
  state.users = userData.users;
  if (!state.projects.some((project) => project.id === state.selectedProjectId)) {
    state.selectedProjectId = state.projects[0]?.id || null;
  }
  render();
}

function openWorkspace(user) {
  state.user = user;
  elements.auth.classList.add("hidden");
  elements.shell.classList.remove("hidden");
  $("#profile-name").textContent = user.name;
  $("#profile-email").textContent = user.email;
  $("#profile-avatar").textContent = initials(user.name);
  $("#profile-avatar").className = `avatar ${avatarClass(user.id)}`;
  loadWorkspace().then(connectLiveUpdates).catch((error) => showToast(error.message, "error"));
}

async function initialize() {
  try {
    const data = await api("/api/auth/me");
    openWorkspace(data.user);
  } catch {
    elements.auth.classList.remove("hidden");
  }
}

function renderProjects() {
  elements.projectList.innerHTML = state.projects.map((project) => {
    const count = state.tasks.filter((task) => task.projectId === project.id).length;
    return `<button class="project-link${project.id === state.selectedProjectId ? " selected" : ""}" data-project-id="${escapeHtml(project.id)}"><span class="project-dot" style="background:${escapeHtml(project.color)}"></span><span>${escapeHtml(project.name)}</span><span class="project-task-count">${count}</span></button>`;
  }).join("");
  $("#project-count").textContent = String(state.projects.length);
  $$(".project-link").forEach((button) => button.addEventListener("click", () => selectProject(button.dataset.projectId)));
}

function getTaskCommentsCount(taskId) {
  const task = state.tasks.find((item) => item.id === taskId);
  return (state.commentCounts || {})[taskId] ?? task?.commentCount ?? 0;
}

function formatDueDate(dateValue) {
  if (!dateValue) return "";
  const date = new Date(`${dateValue}T12:00:00`);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function dueIsOverdue(dateValue) {
  if (!dateValue) return false;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return new Date(`${dateValue}T00:00:00`) < today;
}

function taskMarkup(task) {
  const assignee = state.users.find((user) => user.id === task.assigneeId);
  const priorityClass = `priority-${task.priority.toLowerCase()}`;
  const date = formatDueDate(task.dueDate);
  const commentCount = getTaskCommentsCount(task.id);
  return `<article class="task-card" draggable="true" data-task-id="${escapeHtml(task.id)}">
    <span class="task-tag ${priorityClass}">${escapeHtml(task.priority)}</span>
    <h3 class="task-title">${escapeHtml(task.title)}</h3>
    ${task.description ? `<p class="task-description">${escapeHtml(task.description)}</p>` : ""}
    <div class="task-meta">
      ${date ? `<span class="task-due${dueIsOverdue(task.dueDate) ? " overdue" : ""}"><svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="2.2" y="3.8" width="11.6" height="10" rx="2" stroke="currentColor" stroke-width="1.3"/><path d="M5 2.5v2.7M11 2.5v2.7M2.5 6.5h11" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>${escapeHtml(date)}</span>` : ""}
      ${commentCount ? `<span class="task-comment-count">☷ ${commentCount}</span>` : ""}
      <span class="task-assignee">${assignee ? `<span class="avatar ${avatarClass(assignee.id)}">${escapeHtml(initials(assignee.name))}</span>` : ""}${assignee ? escapeHtml(assignee.name.split(" ")[0]) : ""}</span>
    </div>
  </article>`;
}

function renderBoard() {
  const project = selectedProject();
  if (!project) {
    elements.board.innerHTML = `<div class="empty-state"><span class="empty-state-icon">▦</span><h2>A little room for a big idea</h2><p>Create a project and give your team a place to get started.</p><button class="button button-primary" id="empty-new-project">＋ Create a project</button></div>`;
    $("#empty-new-project")?.addEventListener("click", openProjectModal);
    return;
  }
  const query = $("#search-input").value.trim().toLowerCase();
  let tasks = projectTasks().filter((task) => (!state.priorities.length || state.priorities.includes(task.priority))
    && (!query || `${task.title} ${task.description}`.toLowerCase().includes(query)));
  if (state.sort === "due") tasks = [...tasks].sort((a, b) => (a.dueDate || "9999").localeCompare(b.dueDate || "9999"));
  if (state.sort === "priority") {
    const rank = { High: 0, Medium: 1, Low: 2 };
    tasks = [...tasks].sort((a, b) => rank[a.priority] - rank[b.priority]);
  }
  const statuses = [
    { id: "todo", title: "To do", className: "column-todo" },
    { id: "inprogress", title: "In progress", className: "column-inprogress" },
    { id: "done", title: "Done", className: "column-done" },
  ];
  elements.board.classList.toggle("list-view", state.boardView === "list");
  elements.board.innerHTML = statuses.map((column) => {
    const columnTasks = tasks.filter((task) => task.status === column.id);
    return `<section class="board-column ${column.className}" data-status="${column.id}">
      <div class="column-heading"><div class="column-title"><span class="column-dot"></span>${column.title}<span class="column-count">${columnTasks.length}</span></div><button class="column-menu" aria-label="${column.title} options">···</button></div>
      <div class="task-list" data-drop-status="${column.id}">${columnTasks.map(taskMarkup).join("")}</div>
      <button class="column-add" data-add-status="${column.id}"><span>＋</span> Add a task</button>
    </section>`;
  }).join("");
  $$(".task-card").forEach((card) => {
    card.addEventListener("click", () => openTaskModal(card.dataset.taskId));
    card.addEventListener("dragstart", (event) => {
      event.dataTransfer.setData("text/plain", card.dataset.taskId);
      event.dataTransfer.effectAllowed = "move";
      card.classList.add("dragging");
    });
    card.addEventListener("dragend", () => card.classList.remove("dragging"));
  });
  $$(".task-list").forEach((list) => {
    list.addEventListener("dragover", (event) => { event.preventDefault(); list.classList.add("drag-over"); });
    list.addEventListener("dragleave", () => list.classList.remove("drag-over"));
    list.addEventListener("drop", async (event) => {
      event.preventDefault();
      list.classList.remove("drag-over");
      const taskId = event.dataTransfer.getData("text/plain");
      const task = state.tasks.find((item) => item.id === taskId);
      if (!task || task.status === list.dataset.dropStatus) return;
      try {
        await api(`/api/tasks/${encodeURIComponent(taskId)}`, { method: "PATCH", body: JSON.stringify({ status: list.dataset.dropStatus }) });
        task.status = list.dataset.dropStatus;
        render();
      } catch (error) { showToast(error.message, "error"); }
    });
  });
  $$(".column-add").forEach((button) => button.addEventListener("click", () => openTaskModal(null, button.dataset.addStatus)));
  $("#task-summary").textContent = `${projectTasks().length} ${projectTasks().length === 1 ? "task" : "tasks"}`;
  const weekAhead = new Date();
  weekAhead.setDate(weekAhead.getDate() + 7);
  const dueThisWeek = projectTasks().filter((task) => task.dueDate && new Date(`${task.dueDate}T00:00:00`) >= new Date(new Date().setHours(0, 0, 0, 0)) && new Date(`${task.dueDate}T00:00:00`) <= weekAhead).length;
  $("#due-summary").textContent = `${dueThisWeek} due this week`;
  $("#filter-badge").classList.toggle("hidden", !state.priorities.length);
  $("#filter-badge").textContent = String(state.priorities.length);
}

function renderHeader() {
  const project = selectedProject();
  $("#breadcrumb-project").textContent = project?.name || "Your projects";
  $("#board-title").textContent = project?.name || "Your projects";
  $("#board-description").textContent = project?.description || "A shared space to get great work done.";
  $("#top-avatars").innerHTML = state.users.slice(0, 4).map((user) => `<span class="avatar ${avatarClass(user.id)}" title="${escapeHtml(user.name)}">${escapeHtml(initials(user.name))}</span>`).join("");
  $("#invite-button").disabled = !project;
  $("#new-task-button").disabled = !project;
}

function render() {
  renderProjects();
  renderHeader();
  renderBoard();
  $$(".nav-link[data-view]").forEach((button) => button.classList.toggle("active", button.dataset.view === state.pageView));
  $$(".view-tab").forEach((button) => button.classList.toggle("active", button.dataset.boardView === state.boardView));
}

function selectProject(projectId) {
  state.selectedProjectId = projectId;
  state.pageView = "board";
  state.priorities = [];
  render();
}

function closeModal() {
  elements.modalRoot.innerHTML = "";
  document.removeEventListener("keydown", handleModalEscape);
  state.activeTaskId = null;
}

function modalFrame(title, subtitle, body) {
  elements.modalRoot.innerHTML = `<div class="modal-backdrop" data-backdrop><section class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title"><header class="modal-header"><div><h2 id="modal-title">${escapeHtml(title)}</h2><p>${escapeHtml(subtitle)}</p></div><button class="modal-close" type="button" aria-label="Close dialog">×</button></header>${body}</section></div>`;
  $(".modal-close").addEventListener("click", closeModal);
  $(".modal-backdrop").addEventListener("click", (event) => { if (event.target === event.currentTarget) closeModal(); });
  document.addEventListener("keydown", handleModalEscape);
}

function handleModalEscape(event) {
  if (event.key === "Escape" && elements.modalRoot.firstElementChild) closeModal();
}

function openTaskModal(taskId = null, initialStatus = "todo") {
  const task = taskId ? state.tasks.find((item) => item.id === taskId) : null;
  if (taskId && !task) return;
  state.activeTaskId = taskId;
  const assignees = state.users.map((user) => `<option value="${escapeHtml(user.id)}"${user.id === task?.assigneeId ? " selected" : ""}>${escapeHtml(user.name)}</option>`).join("");
  const statuses = [["todo", "To do"], ["inprogress", "In progress"], ["done", "Done"]]
    .map(([value, label]) => `<option value="${value}"${(task?.status || initialStatus) === value ? " selected" : ""}>${label}</option>`).join("");
  const body = `<form id="task-form" class="modal-body">
      <label class="modal-field">Task name<input name="title" maxlength="160" placeholder="Give this task a clear name" value="${escapeHtml(task?.title || "")}" required autofocus></label>
      <label class="modal-field">Description<textarea name="description" maxlength="3000" placeholder="What does done look like?">${escapeHtml(task?.description || "")}</textarea></label>
      <div class="form-row">
        <label class="modal-field">Status<select name="status">${statuses}</select></label>
        <label class="modal-field">Priority<select name="priority">${["Low", "Medium", "High"].map((item) => `<option${(task?.priority || "Medium") === item ? " selected" : ""}>${item}</option>`).join("")}</select></label>
      </div>
      <div class="form-row">
        <label class="modal-field">Assignee<select name="assigneeId"><option value="">Unassigned</option>${assignees}</select></label>
        <label class="modal-field">Due date<input name="dueDate" type="date" value="${escapeHtml(task?.dueDate || "")}"></label>
      </div>
      <div class="modal-footer">
        ${task ? '<button id="delete-task" class="button button-danger button-small" type="button">Delete task</button>' : '<span></span>'}
        <div class="modal-footer-right"><button class="button button-quiet button-small" type="button" data-cancel>Cancel</button><button class="button button-primary button-small" type="submit">${task ? "Save changes" : "Create task"}</button></div>
      </div>
    </form>
    ${task ? `<section class="modal-body" style="padding-top:0"><div class="comments-section"><div class="comments-heading">Conversation</div><div id="comments-list" class="comments-list"><span class="comment-body">Loading comments…</span></div><form id="comment-form" class="comment-composer"><textarea name="body" maxlength="2000" placeholder="Write a comment…" required aria-label="Write a comment"></textarea><button class="button button-primary" type="submit">Send</button></form></div></section>` : ""}`;
  modalFrame(task ? "Task details" : "New task", task ? "Keep the team in the loop." : `Add a task to ${selectedProject()?.name || "this project"}.`, body);
  $("[data-cancel]").addEventListener("click", closeModal);
  $("#task-form").addEventListener("submit", saveTask);
  if (task) {
    $("#delete-task").addEventListener("click", deleteTask);
    $("#comment-form").addEventListener("submit", addComment);
    loadComments(task.id);
  }
  $("input[name=title]", $("#task-form")).focus();
}

async function saveTask(event) {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const values = Object.fromEntries(form.entries());
  const task = {
    title: values.title,
    description: values.description,
    status: values.status,
    priority: values.priority,
    assigneeId: values.assigneeId || null,
    dueDate: values.dueDate,
  };
  const taskId = state.activeTaskId;
  const submit = $('button[type="submit"]', event.currentTarget);
  submit.disabled = true;
  try {
    const result = taskId
      ? await api(`/api/tasks/${encodeURIComponent(taskId)}`, { method: "PATCH", body: JSON.stringify(task) })
      : await api("/api/tasks", { method: "POST", body: JSON.stringify({ ...task, projectId: state.selectedProjectId }) });
    const index = state.tasks.findIndex((item) => item.id === result.task.id);
    if (index >= 0) state.tasks[index] = result.task;
    else state.tasks.push(result.task);
    closeModal();
    render();
    showToast(taskId ? "Task updated." : "Task added to the board.");
  } catch (error) {
    showToast(error.message, "error");
    submit.disabled = false;
  }
}

async function deleteTask() {
  const taskId = state.activeTaskId;
  if (!taskId) return;
  try {
    await api(`/api/tasks/${encodeURIComponent(taskId)}`, { method: "DELETE" });
    state.tasks = state.tasks.filter((task) => task.id !== taskId);
    closeModal();
    render();
    showToast("Task deleted.");
  } catch (error) { showToast(error.message, "error"); }
}

async function loadComments(taskId) {
  try {
    const { comments } = await api(`/api/tasks/${encodeURIComponent(taskId)}/comments`);
    if (state.activeTaskId !== taskId) return;
    state.commentCounts = state.commentCounts || {};
    state.commentCounts[taskId] = comments.length;
    const list = $("#comments-list");
    if (!list) return;
    list.innerHTML = comments.length ? comments.map((comment) => `<article class="comment-item"><span class="avatar ${avatarClass(comment.user.id)}">${escapeHtml(initials(comment.user.name))}</span><div class="comment-copy"><div class="comment-meta">${escapeHtml(comment.user.name)}<time>${escapeHtml(new Date(comment.createdAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }))}</time></div><p class="comment-body">${escapeHtml(comment.body)}</p></div></article>`).join("") : '<span class="comment-body">No comments yet. Start the conversation.</span>';
    renderBoard();
  } catch (error) { showToast(error.message, "error"); }
}

async function addComment(event) {
  event.preventDefault();
  const formElement = event.currentTarget;
  const form = new FormData(formElement);
  const body = String(form.get("body") || "").trim();
  if (!body) return;
  const taskId = state.activeTaskId;
  const submit = $('button[type="submit"]', event.currentTarget);
  submit.disabled = true;
  try {
    await api(`/api/tasks/${encodeURIComponent(taskId)}/comments`, { method: "POST", body: JSON.stringify({ body }) });
    formElement.reset();
    await loadComments(taskId);
  } catch (error) {
    showToast(error.message, "error");
  } finally {
    if (submit.isConnected) submit.disabled = false;
  }
}

function openProjectModal() {
  const body = `<form id="project-form" class="modal-body">
    <label class="modal-field">Project name<input name="name" maxlength="80" placeholder="e.g. Product launch" required></label>
    <label class="modal-field">What are you working on?<textarea name="description" maxlength="300" placeholder="A short description helps everyone get the picture."></textarea></label>
    <div class="modal-footer"><span></span><div class="modal-footer-right"><button class="button button-quiet button-small" type="button" data-cancel>Cancel</button><button class="button button-primary button-small" type="submit">Create project</button></div></div>
  </form>`;
  modalFrame("Create a project", "Give your team a shared space to make progress.", body);
  $("[data-cancel]").addEventListener("click", closeModal);
  $("#project-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const submit = $('button[type="submit"]', event.currentTarget);
    submit.disabled = true;
    try {
      const { project } = await api("/api/projects", { method: "POST", body: JSON.stringify(Object.fromEntries(form.entries())) });
      state.projects.push(project);
      state.selectedProjectId = project.id;
      closeModal();
      render();
      showToast("Your new project is ready.");
    } catch (error) { showToast(error.message, "error"); submit.disabled = false; }
  });
  $('input[name="name"]', $("#project-form")).focus();
}

function openFilterPopover() {
  closePopover();
  const button = $("#filter-button");
  const rect = button.getBoundingClientRect();
  const selected = new Set(state.priorities);
  const popover = document.createElement("div");
  popover.className = "popover";
  popover.style.top = `${rect.bottom + 8}px`;
  popover.style.right = `${Math.max(14, window.innerWidth - rect.right)}px`;
  popover.innerHTML = `<h3 class="popover-title">Filter by priority</h3>${["High", "Medium", "Low"].map((priority) => `<label class="filter-option"><input type="checkbox" value="${priority}"${selected.has(priority) ? " checked" : ""}>${priority} priority</label>`).join("")}<div class="filter-actions"><button data-clear>Clear</button><button class="apply-filter" data-apply>Apply</button></div>`;
  document.body.append(popover);
  popover.addEventListener("click", (event) => event.stopPropagation());
  $("[data-clear]", popover).addEventListener("click", () => { state.priorities = []; closePopover(); renderBoard(); });
  $("[data-apply]", popover).addEventListener("click", () => {
    state.priorities = $$('input[type="checkbox"]:checked', popover).map((input) => input.value);
    closePopover();
    renderBoard();
  });
  window.setTimeout(() => document.addEventListener("click", closePopover, { once: true }), 0);
}

function closePopover() {
  $(".popover")?.remove();
}

function openInviteModal() {
  const project = selectedProject();
  if (!project) return;
  const members = state.users.filter((user) => project.memberIds.includes(user.id));
  const body = `<div class="modal-body">
    <div class="comments-section" style="padding-top:0;border-top:0"><div class="comments-heading">On this project · ${members.length}</div><div class="comments-list">${members.map((user) => `<article class="comment-item"><span class="avatar ${avatarClass(user.id)}">${escapeHtml(initials(user.name))}</span><div class="comment-copy"><div class="comment-meta">${escapeHtml(user.name)}${user.id === project.ownerId ? '<span style="color:#aaa9b6;font-size:8px;font-weight:400">Project owner</span>' : ""}</div><p class="comment-body">${escapeHtml(user.email)}</p></div></article>`).join("")}</div></div>
    <form id="invite-form" class="comment-composer"><input name="email" type="email" placeholder="teammate@company.com" required style="flex:1;min-width:0;height:37px;padding:9px;border:1px solid #e9e8ef;border-radius:7px;outline:0;font-size:10px"><button class="button button-primary" type="submit">Invite</button></form>
    <p style="margin:0;color:#a09faf;font-size:9px;line-height:1.5">Invite an existing Teamflow member to collaborate on this project.</p>
  </div>`;
  modalFrame("Share this project", project.name, body);
  $("#invite-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const submit = $('button[type="submit"]', event.currentTarget);
    submit.disabled = true;
    const email = new FormData(event.currentTarget).get("email");
    try {
      await api(`/api/projects/${encodeURIComponent(project.id)}/members`, { method: "POST", body: JSON.stringify({ email }) });
      await loadWorkspace();
      showToast("Your teammate has been added to the project.");
      openInviteModal();
    } catch (error) { showToast(error.message, "error"); submit.disabled = false; }
  });
}

function connectLiveUpdates() {
  if (state.socket) state.socket.close();
  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  state.socket = new WebSocket(`${protocol}//${location.host}/ws`);
  state.socket.addEventListener("message", (event) => {
    try {
      const message = JSON.parse(event.data);
      if (message.type === "project.member_added") {
        loadWorkspace().then(() => showToast("A teammate shared a project with you."))
          .catch((error) => showToast(error.message, "error"));
        return;
      }
      if (message.projectId && message.projectId !== state.selectedProjectId) {
        if (message.type === "project.created") showToast("A teammate shared a new project with you.");
        return;
      }
      if (message.type === "connected") return;
      window.clearTimeout(refreshTimer);
      refreshTimer = window.setTimeout(async () => {
        try {
          await loadWorkspace();
          if (message.type === "comment.created" && message.taskId !== state.activeTaskId) showToast("A teammate added a comment.");
          if (message.taskId === state.activeTaskId && message.type === "comment.created") await loadComments(message.taskId);
        } catch (error) { showToast(error.message, "error"); }
      }, 120);
    } catch { showToast("A live update could not be read.", "error"); }
  });
  state.socket.addEventListener("close", () => {
    if (!state.user) return;
    window.setTimeout(() => { if (state.user) connectLiveUpdates(); }, 3000);
  });
}

function setAuthMode(register) {
  isRegister = register;
  elements.nameField.classList.toggle("hidden", !register);
  $("#auth-name").required = register;
  $("#auth-password").autocomplete = register ? "new-password" : "current-password";
  elements.title.innerHTML = register ? "Good work<br>starts together." : "Welcome<br>back to it.";
  elements.submit.innerHTML = register ? 'Create account <span aria-hidden="true">→</span>' : 'Sign in <span aria-hidden="true">→</span>';
  elements.switchCopy.textContent = register ? "Already have an account?" : "New to Teamflow?";
  elements.switch.textContent = register ? "Sign in" : "Create an account";
  elements.error.textContent = "";
}

elements.switch.addEventListener("click", () => setAuthMode(!isRegister));
elements.form.addEventListener("submit", async (event) => {
  event.preventDefault();
  elements.error.textContent = "";
  const body = {
    email: $("#auth-email").value,
    password: $("#auth-password").value,
    ...(isRegister ? { name: $("#auth-name").value } : {}),
  };
  elements.submit.disabled = true;
  try {
    const { user } = await api(isRegister ? "/api/auth/register" : "/api/auth/login", { method: "POST", body: JSON.stringify(body) });
    openWorkspace(user);
  } catch (error) { elements.error.textContent = error.message; }
  finally { elements.submit.disabled = false; }
});

$("#demo-login").addEventListener("click", async () => {
  $("#auth-error").textContent = "";
  $("#demo-login").disabled = true;
  try {
    const { user } = await api("/api/auth/demo", { method: "POST" });
    openWorkspace(user);
  } catch (error) { $("#auth-error").textContent = error.message; }
  finally { $("#demo-login").disabled = false; }
});

$("#new-project-shortcut").addEventListener("click", openProjectModal);
$("#new-task-button").addEventListener("click", () => openTaskModal());
$("#filter-button").addEventListener("click", openFilterPopover);
$("#invite-button").addEventListener("click", openInviteModal);
$("#share-button").addEventListener("click", openInviteModal);
$("#search-input").addEventListener("input", renderBoard);
$("#project-menu").addEventListener("click", () => showToast("Project settings are coming soon."));
$("#workspace-button").addEventListener("click", () => showToast("You’re in your personal workspace."));
$("#profile-button").addEventListener("click", async () => {
  if (!window.confirm("Sign out of Teamflow?")) return;
  try {
    await api("/api/auth/logout", { method: "POST", body: "{}" });
    state.user = null;
    state.socket?.close();
    elements.shell.classList.add("hidden");
    elements.auth.classList.remove("hidden");
  } catch (error) { showToast(error.message, "error"); }
});
$("#notifications-button").addEventListener("click", () => showToast("You’re all caught up."));
$("#help-button").addEventListener("click", () => showToast("Tip: drag a task between columns to update its status."));
$("#sort-button").addEventListener("click", () => {
  const options = ["default", "due", "priority"];
  state.sort = options[(options.indexOf(state.sort) + 1) % options.length];
  $("#sort-button span").textContent = `Sort: ${state.sort}`;
  renderBoard();
});
$$(".view-tab").forEach((button) => button.addEventListener("click", () => {
  state.boardView = button.dataset.boardView;
  render();
}));
$$(".nav-link[data-view]").forEach((button) => button.addEventListener("click", () => {
  const view = button.dataset.view;
  if (view === "overview") return showToast("Your projects are ready when you are.");
  if (view === "inbox") return showToast("You’re all caught up.");
  state.pageView = view;
  render();
}));

initialize();
