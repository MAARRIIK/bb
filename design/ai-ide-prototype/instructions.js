const TEAM_FIELDS = { rules: 10000 };
const ROLE_FIELDS = { systemPrompt: 20000, rules: 10000 };

function fail(field, message) {
  const error = new Error(message);
  error.name = "InstructionValidationError";
  error.field = field;
  throw error;
}

function record(value, field) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    fail(field, "Ожидается объект.");
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    fail(field, "Ожидается обычный объект.");
  }
  return value;
}

function text(value, field, limit) {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") fail(field, "Ожидается текст.");
  const normalized = value.replace(/\r\n?/g, "\n");
  if (normalized.length > limit) fail(field, `Не больше ${limit} символов.`);
  return normalized;
}

function normalize(value, fields) {
  const input = record(value ?? {}, "instructions");
  const revision = input.revision ?? 0;
  if (!Number.isSafeInteger(revision) || revision < 0) {
    fail("revision", "Некорректная ревизия инструкций.");
  }
  return Object.fromEntries([
    ...Object.entries(fields).map(([field, limit]) => [field, text(input[field], field, limit)]),
    ["revision", revision],
  ]);
}

export const normalizeTeamInstructions = value => normalize(value, TEAM_FIELDS);
export const normalizeRoleInstructions = value => normalize(value, ROLE_FIELDS);

function update(current, changes, fields) {
  const before = normalize(current, fields);
  const after = normalize({ ...before, ...record(changes ?? {}, "changes"), revision: before.revision }, fields);
  if (Object.keys(fields).some(field => before[field] !== after[field])) {
    if (before.revision === Number.MAX_SAFE_INTEGER) fail("revision", "Ревизия исчерпана.");
    after.revision += 1;
  }
  return after;
}

export const updateTeamInstructions = (current, changes) => update(current, changes, TEAM_FIELDS);
export const updateRoleInstructions = (current, changes) => update(current, changes, ROLE_FIELDS);

function identifier(value, field) {
  if (typeof value !== "string" || !value.trim()) fail(field, "Нужен непустой ID.");
  return value;
}

function timestamp(value, field) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    fail(field, "Нужна явная временная метка.");
  }
  return value;
}

function taskCopy(value) {
  if (value === undefined || value === null) return null;
  const task = record(value, "task");
  return {
    id: identifier(task.id, "task.id"),
    title: text(task.title, "task.title", Infinity),
    detail: text(task.detail, "task.detail", Infinity),
  };
}

function frozen(value) {
  if (value && typeof value === "object") {
    Object.values(value).forEach(frozen);
    Object.freeze(value);
  }
  return value;
}

export function captureInstructionRequest(team, { requestId, requestedAt, task } = {}) {
  record(team, "team");
  if (!Array.isArray(team.roles)) fail("roles", "Нужен список ролей команды.");
  const roles = new Map();
  for (const role of team.roles) {
    record(role, "role");
    const roleId = identifier(role.id, "role.id");
    if (roles.has(roleId)) fail("role.id", "ID роли повторяется.");
    roles.set(roleId, normalizeRoleInstructions(role.instructions));
  }
  return frozen({
    schemaVersion: 1,
    requestId: identifier(requestId, "requestId"),
    requestedAt: timestamp(requestedAt, "requestedAt"),
    teamId: identifier(team.id, "team.id"),
    team: normalizeTeamInstructions(team.instructions),
    roles: Object.fromEntries(roles),
    task: taskCopy(task),
  });
}

export function captureExecutionInstructions(request, roleId, { executionId, attempt, capturedAt, task } = {}) {
  record(request, "request");
  if (request.schemaVersion !== 1) fail("schemaVersion", "Неизвестный формат снимка.");
  identifier(roleId, "roleId");
  const roles = record(request.roles, "request.roles");
  if (!Object.hasOwn(roles, roleId)) fail("roleId", "Роли нет в снимке. Нужен новый запрос.");
  if (!Number.isSafeInteger(attempt) || attempt < 0) fail("attempt", "Некорректный номер попытки.");
  const team = normalizeTeamInstructions(record(request.team, "request.team"));
  const role = normalizeRoleInstructions(record(roles[roleId], "request.role"));
  return frozen({
    schemaVersion: 1,
    requestId: identifier(request.requestId, "requestId"),
    executionId: identifier(executionId, "executionId"),
    attempt,
    roleId,
    capturedAt: timestamp(capturedAt, "capturedAt"),
    teamRevision: team.revision,
    roleRevision: role.revision,
    team,
    role,
    task: taskCopy(task === undefined ? request.task : task),
  });
}

