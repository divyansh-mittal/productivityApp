(() => {
  'use strict';

  // --- Date Helpers (Local Midnight Rollover) ---
  function toDateKey(date = new Date()) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function parseDateKey(key) {
    const [y, m, d] = key.split('-').map(Number);
    return new Date(y, m - 1, d);
  }

  function addDays(key, delta) {
    const dt = parseDateKey(key);
    dt.setDate(dt.getDate() + delta);
    return toDateKey(dt);
  }

  function diffDays(fromKey, toKey) {
    const a = parseDateKey(fromKey);
    const b = parseDateKey(toKey);
    return Math.round((b - a) / 86400000);
  }

  // --- Routine Schedules ---
  const SCHEDULES = {
    workday: {
      blocks: [
        { start: 0, end: 360, label: 'Sleep' },
        { start: 360, end: 540, label: 'Exercise' },
        { start: 540, end: 600, label: 'Morning Prep' },
        { start: 600, end: 840, label: 'Job' },
        { start: 840, end: 900, label: 'Lunch Break' },
        { start: 900, end: 1020, label: 'Job' },
        { start: 1020, end: 1080, label: 'Transition / Rest' },
        { start: 1080, end: 1260, label: 'CAT Prep (3h)' },
        { start: 1260, end: 1320, label: 'Read' },
        { start: 1320, end: 1380, label: 'Evening Break' },
        { start: 1380, end: 1440, label: 'Sleep' }
      ],
      habits: [
        { id: 'exercise', title: 'Exercise', time: '6:00–9:00 AM', category: 'exercise', catHours: 0 },
        { id: 'cat', title: 'CAT Prep (3h)', time: '6:00–9:00 PM', category: 'cat', catHours: 3 },
        { id: 'read', title: 'Read', time: '9:00–10:00 PM', category: 'read', catHours: 0 }
      ]
    },
    offday: {
      blocks: [
        { start: 0, end: 360, label: 'Sleep' },
        { start: 360, end: 600, label: 'Morning Rest' },
        { start: 600, end: 840, label: 'CAT Prep' },
        { start: 840, end: 900, label: 'Lunch Break' },
        { start: 900, end: 1020, label: 'CAT Prep' },
        { start: 1020, end: 1080, label: 'Evening Rest' },
        { start: 1080, end: 1140, label: 'Walk' },
        { start: 1140, end: 1260, label: 'Personal Time' },
        { start: 1260, end: 1320, label: 'Read' },
        { start: 1320, end: 1380, label: 'Evening Break' },
        { start: 1380, end: 1440, label: 'Sleep' }
      ],
      habits: [
        { id: 'cat', title: 'CAT Prep (6h)', time: '10:00 AM–5:00 PM', category: 'cat', catHours: 6 },
        { id: 'walk', title: 'Walk', time: '6:00–7:00 PM', category: 'exercise', catHours: 0 },
        { id: 'read', title: 'Read', time: '9:00–10:00 PM', category: 'read', catHours: 0 }
      ]
    }
  };

  function formatMinutes(mins) {
    const h24 = Math.floor(mins / 60) % 24;
    const m = String(mins % 60).padStart(2, '0');
    const ampm = h24 >= 12 ? 'PM' : 'AM';
    const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
    return `${h12}:${m} ${ampm}`;
  }

  // --- App State ---
  const STORAGE_KEY = 'today_app_state_v1';
  const SYNC_CFG_KEY = 'today_app_sync_cfg_v1';

  const defaultState = {
    updatedAt: Date.now(),
    tasks: [],
    habitLogs: {},
    habitMeta: {},
    dayOverrides: {},
    dayOverrideMeta: {},
    settings: {
      theme: 'auto',
      streakThreshold: 80,
      graceDay: true
    }
  };

  let state = loadState();
  let syncConfig = loadSyncConfig();
  let activeTab = 'today';
  let doneExpanded = false;
  let undoTimer = null;
  let lastUndoAction = null;
  let editingSubtasks = [];
  let selectedWeekdays = [];

  function isReadOnly() {
    return Boolean(syncConfig.readOnly);
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return structuredClone(defaultState);
      const parsed = JSON.parse(raw);
      return {
        ...structuredClone(defaultState),
        ...parsed,
        habitMeta: parsed.habitMeta || {},
        dayOverrideMeta: parsed.dayOverrideMeta || {},
        settings: { ...structuredClone(defaultState).settings, ...(parsed.settings || {}) }
      };
    } catch {
      return structuredClone(defaultState);
    }
  }

  function saveState(triggerSync = true) {
    if (isReadOnly()) return;
    state.updatedAt = Date.now();
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    if (triggerSync) queueSync();
  }

  function setHabitValue(dateKey, habitId, value, ts = Date.now()) {
    if (!state.habitLogs[dateKey]) state.habitLogs[dateKey] = {};
    if (!state.habitMeta[dateKey]) state.habitMeta[dateKey] = {};
    state.habitLogs[dateKey][habitId] = Boolean(value);
    state.habitMeta[dateKey][habitId] = {
      value: Boolean(value),
      updatedAt: ts
    };
  }

  function setDayModeValue(dateKey, mode, ts = Date.now()) {
    state.dayOverrides[dateKey] = mode;
    state.dayOverrideMeta[dateKey] = {
      mode,
      updatedAt: ts
    };
  }

  function loadSyncConfig() {
    try {
      return {
        owner: '',
        repo: '',
        path: 'tasks.json',
        token: '',
        readOnly: false,
        ...(JSON.parse(localStorage.getItem(SYNC_CFG_KEY)) || {})
      };
    } catch {
      return { owner: '', repo: '', path: 'tasks.json', token: '', readOnly: false };
    }
  }

  // --- Day Mode & Routine Engine ---
  function getDayMode(dateKey) {
    if (state.dayOverrides[dateKey]) return state.dayOverrides[dateKey];
    const day = parseDateKey(dateKey).getDay();
    return day === 0 || day === 6 ? 'offday' : 'workday';
  }

  function isTaskScheduledForDate(task, dateKey) {
    if (task.deleted) return false;
    const start = task.startDate || task.createdAt || dateKey;
    if (dateKey < start) return false;

    const rec = task.recurrence || 'none';
    if (rec === 'none') {
      if (task.completedOn && task.completedOn < dateKey) return false;
      return true;
    }

    const dt = parseDateKey(dateKey);
    const dow = dt.getDay();
    const mode = getDayMode(dateKey);

    if (rec === 'daily') return true;
    if (rec === 'weekdays') return mode === 'workday';
    if (rec === 'weekends') return mode === 'offday';
    if (rec === 'weekly') {
      const days = task.weekdays && task.weekdays.length ? task.weekdays : [parseDateKey(start).getDay()];
      return days.includes(dow);
    }
    if (rec === 'interval') {
      const step = Math.max(2, Number(task.intervalDays) || 3);
      return diffDays(start, dateKey) % step === 0;
    }
    if (rec === 'monthly') {
      return dt.getDate() === parseDateKey(start).getDate();
    }
    return false;
  }

  function isTaskCompletedOnDate(task, dateKey) {
    if ((task.recurrence || 'none') === 'none') {
      return task.completedOn === dateKey;
    }
    return Array.isArray(task.completedDates) && task.completedDates.includes(dateKey);
  }

  // --- Quick-Add Natural Parsing ---
  function parseQuickAdd(raw) {
    let text = raw.trim();
    const todayKey = toDateKey();
    let startDate = todayKey;
    let dueDate = '';
    let recurrence = 'none';
    let tag = '';

    const tagMatch = text.match(/(^|\s)(#[a-zA-Z0-9_-]+)/);
    if (tagMatch) {
      tag = tagMatch[2];
      text = text.replace(tagMatch[0], ' ').trim();
    }

    if (/\btomorrow\b/i.test(text)) {
      startDate = addDays(todayKey, 1);
      dueDate = startDate;
      text = text.replace(/\btomorrow\b/i, '').trim();
    } else if (/\b(sat|saturday)\b/i.test(text)) {
      const d = new Date();
      const offset = (6 - d.getDay() + 7) % 7 || 7;
      startDate = addDays(todayKey, offset);
      dueDate = startDate;
      text = text.replace(/\b(sat|saturday)\b/i, '').trim();
    } else if (/\b(sun|sunday)\b/i.test(text)) {
      const d = new Date();
      const offset = (7 - d.getDay()) % 7 || 7;
      startDate = addDays(todayKey, offset);
      dueDate = startDate;
      text = text.replace(/\b(sun|sunday)\b/i, '').trim();
    } else if (/\bevery day|daily\b/i.test(text)) {
      recurrence = 'daily';
      text = text.replace(/\b(every day|daily)\b/i, '').trim();
    }

    return { title: text || raw.trim(), startDate, dueDate, recurrence, tag };
  }

  function applyReadOnlyUI() {
    const ro = isReadOnly();
    const dock = document.getElementById('quickAddDock');
    const newTaskBtn = document.getElementById('openNewTaskBtn');
    const modeBtn = document.getElementById('dayModeBtn');

    if (newTaskBtn) newTaskBtn.classList.toggle('hidden', ro);
    if (modeBtn) modeBtn.disabled = ro;

    if (dock) {
      if (ro) {
        dock.classList.add('hidden');
      } else if (activeTab === 'today' || activeTab === 'upcoming') {
        dock.classList.remove('hidden');
      }
    }
  }

  // --- Rendering: Today ---
  function renderToday() {
    const now = new Date();
    const todayKey = toDateKey(now);
    const mode = getDayMode(todayKey);
    const schedule = SCHEDULES[mode];
    const ro = isReadOnly();

    document.getElementById('headerTitle').textContent = ro ? 'Today (Read-Only)' : 'Today';
    document.getElementById('headerDate').textContent = now.toLocaleDateString('en-US', {
      weekday: 'short', month: 'short', day: 'numeric'
    });

    const modeBtn = document.getElementById('dayModeBtn');
    const modeLabel = document.getElementById('dayModeLabel');
    modeLabel.textContent = mode === 'workday' ? 'Workday' : 'Off Day';
    modeBtn.classList.toggle('offday', mode === 'offday');

    const mins = now.getHours() * 60 + now.getMinutes();
    const idx = schedule.blocks.findIndex((b) => mins >= b.start && mins < b.end);
    const currentBlock = schedule.blocks[idx] || schedule.blocks[0];
    const nextBlock = schedule.blocks[(idx + 1) % schedule.blocks.length];

    document.getElementById('nowText').textContent =
      `${formatMinutes(currentBlock.start)}–${formatMinutes(currentBlock.end)} · ${currentBlock.label}`;
    document.getElementById('nextText').textContent =
      `${formatMinutes(nextBlock.start)}–${formatMinutes(nextBlock.end)} · ${nextBlock.label}`;

    const logs = state.habitLogs[todayKey] || {};
    const routineListEl = document.getElementById('routineList');
    routineListEl.innerHTML = '';

    const habitTotal = schedule.habits.length;
    let habitDone = 0;

    schedule.habits.forEach((h) => {
      const done = Boolean(logs[h.id]);
      if (done) habitDone++;
      const card = document.createElement('div');
      card.className = `task-card ${done ? 'completed' : ''}`;
      card.innerHTML = `
        <button class="check-btn habit" aria-label="Toggle ${h.title}" ${ro ? 'disabled' : ''}>${done ? '✓' : ''}</button>
        <div class="task-body">
          <div class="task-title">${h.title}</div>
        </div>
        <span class="time-window">${h.time}</span>
      `;
      if (!ro) {
        card.querySelector('.check-btn').addEventListener('click', () => toggleHabit(todayKey, h.id, h.title));
      }
      routineListEl.appendChild(card);
    });

    const dueTasks = state.tasks.filter((t) => isTaskScheduledForDate(t, todayKey));
    const activeTasks = [];
    const completedTodayTasks = [];

    dueTasks.forEach((t) => {
      if (isTaskCompletedOnDate(t, todayKey)) {
        completedTodayTasks.push(t);
      } else {
        activeTasks.push(t);
      }
    });

    const pct = habitTotal ? Math.round((habitDone / habitTotal) * 100) : 0;
    document.getElementById('routineCounter').textContent = `${habitDone}/${habitTotal}`;
    document.getElementById('routineRing').style.background =
      `conic-gradient(var(--accent) ${pct}%, var(--border) ${pct}%)`;

    const taskListEl = document.getElementById('todayTaskList');
    taskListEl.innerHTML = '';
    document.getElementById('taskCounter').textContent = activeTasks.length;
    document.getElementById('emptyTodayState').classList.toggle('hidden', activeTasks.length > 0);

    activeTasks.forEach((t) => {
      taskListEl.appendChild(buildTaskCard(t, todayKey, false, ro));
    });

    const doneSection = document.getElementById('doneSection');
    const doneList = document.getElementById('doneList');
    doneSection.classList.toggle('hidden', completedTodayTasks.length === 0);
    document.getElementById('doneSectionLabel').textContent = `Done today (${completedTodayTasks.length})`;
    doneList.classList.toggle('hidden', !doneExpanded);
    document.getElementById('doneChevron').textContent = doneExpanded ? '▾' : '▸';
    doneList.innerHTML = '';

    completedTodayTasks.forEach((t) => {
      doneList.appendChild(buildTaskCard(t, todayKey, true, ro));
    });

    const streakInfo = computeStreakStats();
    document.getElementById('headerStreakCount').textContent = streakInfo.current;
    applyReadOnlyUI();
  }

  function buildTaskCard(task, todayKey, isDone, ro) {
    const card = document.createElement('div');
    card.className = `task-card ${isDone ? 'completed' : ''}`;

    const badges = [];
    if (task.recurrence && task.recurrence !== 'none') {
      badges.push(`<span class="meta-chip">↻ ${task.recurrence}</span>`);
    }
    if (task.dueDate) {
      const overdueDays = diffDays(task.dueDate, todayKey);
      if (overdueDays > 0 && !isDone) {
        badges.push(`<span class="meta-chip overdue">${overdueDays} ${overdueDays === 1 ? 'day' : 'days'} ago</span>`);
      } else if (overdueDays === 0) {
        badges.push(`<span class="meta-chip due-today">Due today</span>`);
      } else if (overdueDays < 0) {
        badges.push(`<span class="meta-chip">Due ${task.dueDate.slice(5)}</span>`);
      }
    }
    if (task.subtasks && task.subtasks.length > 0) {
      const subDone = task.subtasks.filter((s) => s.done).length;
      badges.push(`<span class="meta-chip">☑ ${subDone}/${task.subtasks.length}</span>`);
    }
    if (task.tag) {
      badges.push(`<span class="meta-chip">${escapeHtml(task.tag)}</span>`);
    }

    card.innerHTML = `
      <button class="check-btn" aria-label="Complete task" ${ro ? 'disabled' : ''}>${isDone ? '✓' : ''}</button>
      <div class="task-body">
        <div class="task-title">${escapeHtml(task.title)}</div>
        ${badges.length ? `<div class="task-meta">${badges.join('')}</div>` : ''}
      </div>
      <span class="time-window">${ro ? '' : '▸'}</span>
    `;

    if (!ro) {
      card.querySelector('.check-btn').addEventListener('click', (e) => {
        e.stopPropagation();
        toggleTask(task.id, todayKey);
      });
      card.querySelector('.task-body').addEventListener('click', () => openTaskModal(task.id));
    }
    return card;
  }

  // --- Toggle Actions & Undo Toast ---
  function toggleHabit(dateKey, habitId, label) {
    if (isReadOnly()) return;
    const prev = Boolean(state.habitLogs[dateKey]?.[habitId]);
    const next = !prev;
    setHabitValue(dateKey, habitId, next, Date.now());
    saveState(true);
    renderToday();

    if (next) {
      showToast(`Completed "${label}"`, () => {
        setHabitValue(dateKey, habitId, false, Date.now());
        saveState(true);
        renderToday();
      });
      checkAllHabitsCelebration(dateKey);
    }
  }

  function toggleTask(taskId, dateKey) {
    if (isReadOnly()) return;
    const task = state.tasks.find((t) => t.id === taskId);
    if (!task) return;

    const rec = task.recurrence || 'none';
    const wasDone = isTaskCompletedOnDate(task, dateKey);

    if (rec === 'none') {
      task.completedOn = wasDone ? null : dateKey;
    } else {
      task.completedDates = task.completedDates || [];
      if (wasDone) {
        task.completedDates = task.completedDates.filter((d) => d !== dateKey);
      } else if (!task.completedDates.includes(dateKey)) {
        task.completedDates.push(dateKey);
      }
    }
    task.updatedAt = Date.now();
    saveState(true);
    renderToday();

    if (!wasDone) {
      showToast(`Completed "${task.title}"`, () => {
        toggleTask(taskId, dateKey);
      });
    }
  }

  function showToast(msg, undoFn) {
    const toast = document.getElementById('undoToast');
    document.getElementById('toastMessage').textContent = msg;
    lastUndoAction = undoFn;
    toast.classList.remove('hidden');
    clearTimeout(undoTimer);
    undoTimer = setTimeout(() => toast.classList.add('hidden'), 4200);
  }

  document.getElementById('toastUndoBtn').addEventListener('click', () => {
    if (lastUndoAction && !isReadOnly()) lastUndoAction();
    document.getElementById('undoToast').classList.add('hidden');
  });

  function checkAllHabitsCelebration(dateKey) {
    const mode = getDayMode(dateKey);
    const habits = SCHEDULES[mode].habits;
    const logs = state.habitLogs[dateKey] || {};
    if (habits.every((h) => logs[h.id])) {
      launchConfetti();
    }
  }

  // --- Rendering: Upcoming ---
  function renderUpcoming() {
    const todayKey = toDateKey();
    const container = document.getElementById('upcomingContainer');
    container.innerHTML = '';
    const ro = isReadOnly();

    const upcoming = state.tasks.filter((t) => {
      if (t.deleted) return false;
      const start = t.startDate || todayKey;
      const isFutureOneOff = (t.recurrence || 'none') === 'none' && start > todayKey && !t.completedOn;
      const isRecurring = (t.recurrence || 'none') !== 'none';
      return isFutureOneOff || isRecurring;
    });

    document.getElementById('emptyUpcomingState').classList.toggle('hidden', upcoming.length > 0);
    if (!upcoming.length) return;

    const groups = {
      'TOMORROW': [],
      'THIS WEEK': [],
      'LATER & RECURRING': []
    };

    const tomorrowKey = addDays(todayKey, 1);
    const weekEndKey = addDays(todayKey, 7);

    upcoming.forEach((t) => {
      const start = t.startDate || todayKey;
      if (start === tomorrowKey) groups['TOMORROW'].push(t);
      else if (start > tomorrowKey && start <= weekEndKey) groups['THIS WEEK'].push(t);
      else groups['LATER & RECURRING'].push(t);
    });

    Object.entries(groups).forEach(([label, list]) => {
      if (!list.length) return;
      const sec = document.createElement('div');
      sec.className = 'section-block';
      sec.innerHTML = `<div class="section-header"><span class="section-title">${label}</span></div>`;
      const cardList = document.createElement('div');
      cardList.className = 'card-list';

      list.forEach((t) => {
        const card = document.createElement('div');
        card.className = 'task-card';
        const info = [];
        if (t.startDate && t.startDate > todayKey) info.push(`Starts ${t.startDate}`);
        if (t.dueDate) info.push(`Due ${t.dueDate}`);
        if (t.recurrence && t.recurrence !== 'none') info.push(`↻ ${t.recurrence}`);
        if (t.tag) info.push(t.tag);

        card.innerHTML = `
          <div class="task-body">
            <div class="task-title">${escapeHtml(t.title)}</div>
            <div class="task-meta">
              ${info.map((i) => `<span class="meta-chip">${escapeHtml(i)}</span>`).join('')}
            </div>
          </div>
          <span class="time-window">${ro ? '' : '▸'}</span>
        `;
        if (!ro) {
          card.addEventListener('click', () => openTaskModal(t.id));
        }
        cardList.appendChild(card);
      });

      sec.appendChild(cardList);
      container.appendChild(sec);
    });
    applyReadOnlyUI();
  }

  // --- Analytics & Heat Map Engine ---
  function getDayCompletion(dateKey, categoryFilter = 'all') {
    const mode = getDayMode(dateKey);
    const habits = SCHEDULES[mode].habits.filter((h) =>
      categoryFilter === 'all' ? true : h.category === categoryFilter
    );
    const logs = state.habitLogs[dateKey] || {};
    const done = habits.filter((h) => logs[h.id]).length;
    return {
      done,
      total: habits.length,
      pct: habits.length ? Math.round((done / habits.length) * 100) : 100
    };
  }

  function computeStreakStats() {
    const todayKey = toDateKey();
    const threshold = Number(state.settings.streakThreshold) || 80;
    const useGrace = Boolean(state.settings.graceDay);

    let best = 0;
    let running = 0;
    const graceUsedInWeek = {};

    for (let i = 179; i >= 0; i--) {
      const key = addDays(todayKey, -i);
      const { pct } = getDayCompletion(key, 'all');
      const weekBucket = Math.floor(i / 7);

      if (pct >= threshold) {
        running++;
      } else if (i === 0) {
        continue;
      } else if (useGrace && !graceUsedInWeek[weekBucket] && running > 0) {
        graceUsedInWeek[weekBucket] = true;
      } else {
        running = 0;
      }
      if (running > best) best = running;
    }
    return { current: running, best };
  }

  function renderInsights() {
    const todayKey = toDateKey();
    const { current, best } = computeStreakStats();
    document.getElementById('statCurrentStreak').textContent = current;
    document.getElementById('statBestStreak').textContent =
      current >= best && current > 0 ? 'Personal record!' : `Best: ${best} days`;

    let cat7 = 0;
    let cat30 = 0;
    for (let i = 0; i < 30; i++) {
      const k = addDays(todayKey, -i);
      const logs = state.habitLogs[k] || {};
      if (logs.cat) {
        const hrs = getDayMode(k) === 'offday' ? 6 : 3;
        cat30 += hrs;
        if (i < 7) cat7 += hrs;
      }
    }
    document.getElementById('statCatWeek').textContent = cat7;
    document.getElementById('statCatMonth').textContent = `${cat30} hrs last 30d`;

    let thisWkSum = 0;
    let prevWkSum = 0;
    for (let i = 0; i < 7; i++) {
      thisWkSum += getDayCompletion(addDays(todayKey, -i)).pct;
      prevWkSum += getDayCompletion(addDays(todayKey, -(i + 7))).pct;
    }
    const thisWkAvg = Math.round(thisWkSum / 7);
    const prevWkAvg = Math.round(prevWkSum / 7);
    const delta = thisWkAvg - prevWkAvg;
    document.getElementById('statWeeklyPct').textContent = `${thisWkAvg}%`;
    document.getElementById('statWeeklyDelta').textContent =
      `${delta >= 0 ? '+' : ''}${delta}% vs last week`;

    const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const dayTotals = Array.from({ length: 7 }, () => ({ sum: 0, count: 0 }));
    for (let i = 0; i < 30; i++) {
      const k = addDays(todayKey, -i);
      const dow = parseDateKey(k).getDay();
      dayTotals[dow].sum += getDayCompletion(k).pct;
      dayTotals[dow].count += 1;
    }
    let bestDow = 0;
    let bestAvg = -1;
    dayTotals.forEach((d, idx) => {
      const avg = d.count ? Math.round(d.sum / d.count) : 0;
      if (avg > bestAvg) {
        bestAvg = avg;
        bestDow = idx;
      }
    });
    document.getElementById('statBestDay').textContent = dayNames[bestDow];
    document.getElementById('statBestDayPct').textContent = `${bestAvg}% avg completion`;

    const filter = document.getElementById('heatmapFilter').value;
    const grid = document.getElementById('heatmapGrid');
    grid.innerHTML = '';

    const todayDt = parseDateKey(todayKey);
    const mondayOffset = (todayDt.getDay() + 6) % 7;
    const endSunday = addDays(todayKey, 6 - mondayOffset);
    const startMonday = addDays(endSunday, -83);

    for (let i = 0; i < 84; i++) {
      const k = addDays(startMonday, i);
      const cell = document.createElement('button');
      cell.className = 'heat-cell';
      if (k <= todayKey) {
        const { done, total, pct } = getDayCompletion(k, filter);
        const lvl = pct === 0 ? 0 : pct < 50 ? 1 : pct < 100 ? 2 : 3;
        cell.classList.add(`lvl-${lvl}`);
        cell.addEventListener('click', () => {
          document.querySelectorAll('.heat-cell.selected').forEach((c) => c.classList.remove('selected'));
          cell.classList.add('selected');
          document.getElementById('heatmapInspect').textContent =
            `${k}: ${done}/${total} done (${pct}%)`;
        });
      }
      grid.appendChild(cell);
    }

    const categories = [
      { key: 'exercise', label: 'Exercise / Walk' },
      { key: 'cat', label: 'CAT Prep' },
      { key: 'read', label: 'Read' }
    ];
    const barsEl = document.getElementById('habitScoresList');
    barsEl.innerHTML = '';

    categories.forEach((c) => {
      let sum = 0;
      for (let i = 0; i < 30; i++) {
        sum += getDayCompletion(addDays(todayKey, -i), c.key).pct;
      }
      const avg = Math.round(sum / 30);
      const row = document.createElement('div');
      row.className = 'habit-bar-row';
      row.innerHTML = `
        <div class="habit-bar-top">
          <span>${c.label}</span>
          <strong>${avg}%</strong>
        </div>
        <div class="bar-track"><div class="bar-fill" style="width:${avg}%"></div></div>
      `;
      barsEl.appendChild(row);
    });

    const milestones = [7, 14, 30, 50, 100];
    const msRow = document.getElementById('milestonesRow');
    msRow.innerHTML = milestones.map((m) => {
      const unlocked = best >= m;
      return `<span class="milestone-badge ${unlocked ? 'unlocked' : ''}">${unlocked ? '★' : '☆'} ${m} Days</span>`;
    }).join('');
  }

  // --- Task Create / Edit Modal ---
  function openTaskModal(taskId = null, prefill = null) {
    if (isReadOnly()) return;
    const overlay = document.getElementById('taskModalOverlay');
    const isNew = !taskId;
    document.getElementById('modalTitle').textContent = isNew ? 'New Task' : 'Edit Task';
    document.getElementById('deleteTaskBtn').classList.toggle('hidden', isNew);

    const task = isNew
      ? {
          id: '',
          title: prefill?.title || '',
          startDate: prefill?.startDate || toDateKey(),
          dueDate: prefill?.dueDate || '',
          recurrence: prefill?.recurrence || 'none',
          weekdays: [],
          intervalDays: 3,
          tag: prefill?.tag || '',
          subtasks: []
        }
      : state.tasks.find((t) => t.id === taskId);

    document.getElementById('editTaskId').value = task.id;
    document.getElementById('editTaskTitle').value = task.title;
    document.getElementById('editStartDate').value = task.startDate || toDateKey();
    document.getElementById('editDueDate').value = task.dueDate || '';
    document.getElementById('editRecurrence').value = task.recurrence || 'none';
    document.getElementById('editTag').value = task.tag || '';
    document.getElementById('editIntervalDays').value = task.intervalDays || 3;

    selectedWeekdays = [...(task.weekdays || [])];
    editingSubtasks = structuredClone(task.subtasks || []);
    updateRecurrenceUI();
    renderModalSubtasks();
    overlay.classList.remove('hidden');
  }

  function updateRecurrenceUI() {
    const rec = document.getElementById('editRecurrence').value;
    document.getElementById('weeklyDaysPicker').classList.toggle('hidden', rec !== 'weekly');
    document.getElementById('intervalPicker').classList.toggle('hidden', rec !== 'interval');
    document.querySelectorAll('.day-pill').forEach((btn) => {
      const d = Number(btn.dataset.day);
      btn.classList.toggle('active', selectedWeekdays.includes(d));
    });
  }

  function renderModalSubtasks() {
    const list = document.getElementById('editSubtaskList');
    list.innerHTML = '';
    editingSubtasks.forEach((st, idx) => {
      const row = document.createElement('div');
      row.className = 'subtask-row';
      row.innerHTML = `
        <input type="checkbox" ${st.done ? 'checked' : ''} />
        <span style="flex:1; ${st.done ? 'text-decoration:line-through;opacity:0.6' : ''}">${escapeHtml(st.text)}</span>
        <button type="button" class="icon-btn">✕</button>
      `;
      row.querySelector('input').addEventListener('change', (e) => {
        editingSubtasks[idx].done = e.target.checked;
        renderModalSubtasks();
      });
      row.querySelector('button').addEventListener('click', () => {
        editingSubtasks.splice(idx, 1);
        renderModalSubtasks();
      });
      list.appendChild(row);
    });
  }

  // --- Conflict-Safe GitHub Sync (Phone = Read/Write, Laptop = Read-Only) ---
  let syncTimeout = null;
  let syncInFlight = false;
  let pendingPush = false;

  function queueSync() {
    if (isReadOnly() || !syncConfig.owner || !syncConfig.repo || !syncConfig.token) return;
    pendingPush = true;
    setSyncBadge('Pending...');
    clearTimeout(syncTimeout);
    syncTimeout = setTimeout(() => syncWithGitHub(true), 1500);
  }

  function setSyncBadge(text) {
    const el = document.getElementById('syncStatusBadge');
    if (el) el.textContent = text;
  }

  function mergeCompletedDates(a = [], b = []) {
    return Array.from(new Set([...(a || []), ...(b || [])]));
  }

  function mergeRemoteState(remote) {
    if (!remote || typeof remote !== 'object') return;

    // In Read-Only mode (e.g., laptop), accept remote snapshot cleanly for viewing
    if (isReadOnly()) {
      state = {
        ...structuredClone(defaultState),
        ...remote,
        settings: state.settings
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      return;
    }

    const map = new Map();
    (remote.tasks || []).forEach((rt) => map.set(rt.id, { ...rt }));

    (state.tasks || []).forEach((lt) => {
      const rt = map.get(lt.id);
      if (!rt) {
        map.set(lt.id, { ...lt });
        return;
      }
      const lTime = lt.updatedAt || 0;
      const rTime = rt.updatedAt || 0;
      const winner = lTime >= rTime ? { ...lt } : { ...rt };
      winner.completedDates = mergeCompletedDates(lt.completedDates, rt.completedDates);
      map.set(lt.id, winner);
    });
    state.tasks = Array.from(map.values());

    const allDates = new Set([
      ...Object.keys(remote.habitLogs || {}),
      ...Object.keys(state.habitLogs || {}),
      ...Object.keys(remote.habitMeta || {}),
      ...Object.keys(state.habitMeta || {})
    ]);

    const nextLogs = {};
    const nextMeta = {};

    allDates.forEach((dateKey) => {
      const rDayLogs = remote.habitLogs?.[dateKey] || {};
      const lDayLogs = state.habitLogs?.[dateKey] || {};
      const rDayMeta = remote.habitMeta?.[dateKey] || {};
      const lDayMeta = state.habitMeta?.[dateKey] || {};

      const habitIds = new Set([
        ...Object.keys(rDayLogs),
        ...Object.keys(lDayLogs),
        ...Object.keys(rDayMeta),
        ...Object.keys(lDayMeta)
      ]);

      nextLogs[dateKey] = {};
      nextMeta[dateKey] = {};

      habitIds.forEach((hId) => {
        const rMeta = rDayMeta[hId];
        const lMeta = lDayMeta[hId];
        const rHas = Object.prototype.hasOwnProperty.call(rDayLogs, hId);
        const lHas = Object.prototype.hasOwnProperty.call(lDayLogs, hId);

        if (lMeta && rMeta) {
          if (lMeta.updatedAt >= rMeta.updatedAt) {
            nextLogs[dateKey][hId] = Boolean(lMeta.value);
            nextMeta[dateKey][hId] = { ...lMeta };
          } else {
            nextLogs[dateKey][hId] = Boolean(rMeta.value);
            nextMeta[dateKey][hId] = { ...rMeta };
          }
        } else if (lMeta) {
          if (rHas && rDayLogs[hId] === true && lMeta.value === false) {
            nextLogs[dateKey][hId] = true;
            nextMeta[dateKey][hId] = { value: true, updatedAt: lMeta.updatedAt };
          } else {
            nextLogs[dateKey][hId] = Boolean(lMeta.value);
            nextMeta[dateKey][hId] = { ...lMeta };
          }
        } else if (rMeta) {
          if (lHas && lDayLogs[hId] === true && rMeta.value === false) {
            nextLogs[dateKey][hId] = true;
            nextMeta[dateKey][hId] = { value: true, updatedAt: rMeta.updatedAt };
          } else {
            nextLogs[dateKey][hId] = Boolean(rMeta.value);
            nextMeta[dateKey][hId] = { ...rMeta };
          }
        } else {
          const val = Boolean(lDayLogs[hId]) || Boolean(rDayLogs[hId]);
          nextLogs[dateKey][hId] = val;
          if (val) {
            nextMeta[dateKey][hId] = { value: true, updatedAt: remote.updatedAt || state.updatedAt || Date.now() };
          }
        }
      });
    });

    state.habitLogs = nextLogs;
    state.habitMeta = nextMeta;

    const allOverrideDates = new Set([
      ...Object.keys(remote.dayOverrides || {}),
      ...Object.keys(state.dayOverrides || {}),
      ...Object.keys(remote.dayOverrideMeta || {}),
      ...Object.keys(state.dayOverrideMeta || {})
    ]);

    const nextOverrides = {};
    const nextOverrideMeta = {};

    allOverrideDates.forEach((dateKey) => {
      const rMode = remote.dayOverrides?.[dateKey];
      const lMode = state.dayOverrides?.[dateKey];
      const rM = remote.dayOverrideMeta?.[dateKey];
      const lM = state.dayOverrideMeta?.[dateKey];

      if (lM && rM) {
        if (lM.updatedAt >= rM.updatedAt) {
          nextOverrides[dateKey] = lM.mode;
          nextOverrideMeta[dateKey] = { ...lM };
        } else {
          nextOverrides[dateKey] = rM.mode;
          nextOverrideMeta[dateKey] = { ...rM };
        }
      } else if (lM) {
        nextOverrides[dateKey] = lM.mode;
        nextOverrideMeta[dateKey] = { ...lM };
      } else if (rM) {
        nextOverrides[dateKey] = rM.mode;
        nextOverrideMeta[dateKey] = { ...rM };
      } else {
        const chosen = lMode || rMode;
        if (chosen) nextOverrides[dateKey] = chosen;
      }
    });

    state.dayOverrides = nextOverrides;
    state.dayOverrideMeta = nextOverrideMeta;

    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  }

  async function fetchRemoteFile(apiBaseUrl, token) {
    const res = await fetch(`${apiBaseUrl}?t=${Date.now()}`, {
      cache: 'no-store',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json'
      }
    });
    if (res.status === 404) return { sha: null, remoteJson: null };
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const decoded = decodeURIComponent(escape(atob((data.content || '').replace(/\n/g, ''))));
    return { sha: data.sha, remoteJson: JSON.parse(decoded) };
  }

  async function putRemoteFile(apiBaseUrl, token, sha, contentObj) {
    const encoded = btoa(unescape(encodeURIComponent(JSON.stringify(contentObj, null, 2))));
    return fetch(apiBaseUrl, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        message: `Sync Today (${new Date().toISOString()})`,
        content: encoded,
        ...(sha ? { sha } : {})
      })
    });
  }

  async function syncWithGitHub(pushLocal = true) {
    const { owner, repo, path, token } = syncConfig;
    if (!owner || !repo || !token) return;
    if (syncInFlight) {
      if (pushLocal && !isReadOnly()) pendingPush = true;
      return;
    }

    syncInFlight = true;
    const filePath = path || 'tasks.json';
    const apiBaseUrl = `https://api.github.com/repos/${owner}/${repo}/contents/${filePath}`;

    try {
      setSyncBadge('Syncing...');
      const { sha, remoteJson } = await fetchRemoteFile(apiBaseUrl, token);

      if (remoteJson) {
        mergeRemoteState(remoteJson);
        renderCurrentTab();
      }

      // Read-only devices (e.g., laptop) never push back to GitHub
      if (isReadOnly() || (!pushLocal && !pendingPush)) {
        setSyncBadge(
          isReadOnly()
            ? `Read-Only · ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
            : `Synced ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
        );
        return;
      }

      pendingPush = false;
      state.updatedAt = Date.now();
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));

      let putRes = await putRemoteFile(apiBaseUrl, token, sha, state);

      if (putRes.status === 409 || putRes.status === 422) {
        const latest = await fetchRemoteFile(apiBaseUrl, token);
        if (latest.remoteJson) {
          mergeRemoteState(latest.remoteJson);
          renderCurrentTab();
        }
        putRes = await putRemoteFile(apiBaseUrl, token, latest.sha, state);
      }

      if (!putRes.ok) throw new Error(`Save ${putRes.status}`);

      setSyncBadge(`Synced ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`);
      renderCurrentTab();
    } catch (err) {
      setSyncBadge(`Err: ${err.message}`);
    } finally {
      syncInFlight = false;
      if (pendingPush && !isReadOnly()) {
        queueSync();
      }
    }
  }

  // --- Event Listeners & Navigation ---
  function switchTab(tab) {
    activeTab = tab;
    document.querySelectorAll('.nav-item').forEach((b) =>
      b.classList.toggle('active', b.dataset.tab === tab)
    );
    document.querySelectorAll('.tab-view').forEach((v) => v.classList.add('hidden'));
    document.getElementById(`view-${tab}`).classList.remove('hidden');

    const showQuickAdd = !isReadOnly() && (tab === 'today' || tab === 'upcoming');
    document.getElementById('quickAddDock').classList.toggle('hidden', !showQuickAdd);

    if (tab !== 'today') {
      const baseTitle = tab.charAt(0).toUpperCase() + tab.slice(1);
      document.getElementById('headerTitle').textContent = isReadOnly() ? `${baseTitle} (Read-Only)` : baseTitle;
    }
    renderCurrentTab();
  }

  function renderCurrentTab() {
    if (activeTab === 'today') renderToday();
    else if (activeTab === 'upcoming') renderUpcoming();
    else if (activeTab === 'insights') renderInsights();
    applyReadOnlyUI();
  }

  document.querySelectorAll('.nav-item').forEach((btn) =>
    btn.addEventListener('click', () => switchTab(btn.dataset.tab))
  );

  document.getElementById('streakChip').addEventListener('click', () => switchTab('insights'));

  document.getElementById('dayModeBtn').addEventListener('click', () => {
    if (isReadOnly()) return;
    const todayKey = toDateKey();
    const nextMode = getDayMode(todayKey) === 'workday' ? 'offday' : 'workday';
    setDayModeValue(todayKey, nextMode, Date.now());
    saveState(true);
    renderToday();
  });

  document.getElementById('toggleDoneBtn').addEventListener('click', () => {
    doneExpanded = !doneExpanded;
    renderToday();
  });

  document.getElementById('quickAddForm').addEventListener('submit', (e) => {
    e.preventDefault();
    if (isReadOnly()) return;
    const input = document.getElementById('quickAddInput');
    if (!input.value.trim()) return;
    const parsed = parseQuickAdd(input.value);
    state.tasks.unshift({
      id: `t_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      ...parsed,
      weekdays: [],
      intervalDays: 3,
      createdAt: toDateKey(),
      completedOn: null,
      completedDates: [],
      subtasks: [],
      updatedAt: Date.now()
    });
    input.value = '';
    saveState(true);
    renderCurrentTab();
  });

  document.getElementById('quickAddDetailsBtn').addEventListener('click', () => {
    if (isReadOnly()) return;
    const raw = document.getElementById('quickAddInput').value.trim();
    openTaskModal(null, raw ? parseQuickAdd(raw) : null);
  });

  document.getElementById('openNewTaskBtn').addEventListener('click', () => openTaskModal(null));
  document.getElementById('closeModalBtn').addEventListener('click', () =>
    document.getElementById('taskModalOverlay').classList.add('hidden')
  );

  document.getElementById('editRecurrence').addEventListener('change', updateRecurrenceUI);
  document.querySelectorAll('.day-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      const d = Number(btn.dataset.day);
      selectedWeekdays = selectedWeekdays.includes(d)
        ? selectedWeekdays.filter((x) => x !== d)
        : [...selectedWeekdays, d];
      updateRecurrenceUI();
    });
  });

  document.getElementById('addSubtaskBtn').addEventListener('click', () => {
    const inp = document.getElementById('newSubtaskInput');
    if (!inp.value.trim()) return;
    editingSubtasks.push({ id: `s_${Date.now()}`, text: inp.value.trim(), done: false });
    inp.value = '';
    renderModalSubtasks();
  });

  document.getElementById('taskEditForm').addEventListener('submit', (e) => {
    e.preventDefault();
    if (isReadOnly()) return;
    const id = document.getElementById('editTaskId').value;
    const payload = {
      title: document.getElementById('editTaskTitle').value.trim(),
      startDate: document.getElementById('editStartDate').value || toDateKey(),
      dueDate: document.getElementById('editDueDate').value || '',
      recurrence: document.getElementById('editRecurrence').value,
      tag: document.getElementById('editTag').value.trim(),
      weekdays: selectedWeekdays,
      intervalDays: Number(document.getElementById('editIntervalDays').value) || 3,
      subtasks: editingSubtasks,
      updatedAt: Date.now()
    };

    if (id) {
      const idx = state.tasks.findIndex((t) => t.id === id);
      if (idx !== -1) state.tasks[idx] = { ...state.tasks[idx], ...payload };
    } else {
      state.tasks.unshift({
        id: `t_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        ...payload,
        createdAt: toDateKey(),
        completedOn: null,
        completedDates: []
      });
    }

    document.getElementById('quickAddInput').value = '';
    document.getElementById('taskModalOverlay').classList.add('hidden');
    saveState(true);
    renderCurrentTab();
  });

  document.getElementById('deleteTaskBtn').addEventListener('click', () => {
    if (isReadOnly()) return;
    const id = document.getElementById('editTaskId').value;
    const task = state.tasks.find((t) => t.id === id);
    if (task) {
      task.deleted = true;
      task.updatedAt = Date.now();
      saveState(true);
    }
    document.getElementById('taskModalOverlay').classList.add('hidden');
    renderCurrentTab();
  });

  document.getElementById('heatmapFilter').addEventListener('change', renderInsights);

  // Settings Controls
  function applyTheme(theme) {
    if (theme === 'auto') {
      const dark = window.matchMedia('(prefers-color-scheme: dark)').matches;
      document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    } else {
      document.documentElement.setAttribute('data-theme', theme);
    }
  }

  document.getElementById('themeSelect').value = state.settings.theme;
  document.getElementById('thresholdSelect').value = String(state.settings.streakThreshold);
  document.getElementById('graceToggle').checked = Boolean(state.settings.graceDay);
  applyTheme(state.settings.theme);

  document.getElementById('themeSelect').addEventListener('change', (e) => {
    state.settings.theme = e.target.value;
    applyTheme(state.settings.theme);
    saveState(false);
  });

  document.getElementById('thresholdSelect').addEventListener('change', (e) => {
    state.settings.streakThreshold = Number(e.target.value);
    saveState(false);
  });

  document.getElementById('graceToggle').addEventListener('change', (e) => {
    state.settings.graceDay = e.target.checked;
    saveState(false);
  });

  // Inject Read-Only Mode toggle inside GitHub Sync card if not already in HTML
  const syncCard = document.querySelector('#view-settings .form-stack');
  if (syncCard && !document.getElementById('ghReadOnly')) {
    const roRow = document.createElement('label');
    roRow.className = 'setting-row';
    roRow.style.borderBottom = 'none';
    roRow.innerHTML = `
      <div>
        <div class="setting-label">Read-Only Mode (Laptop)</div>
        <div class="setting-desc">Pulls data from GitHub without editing or pushing</div>
      </div>
      <input type="checkbox" id="ghReadOnly" class="toggle-input" />
    `;
    syncCard.insertBefore(roRow, syncCard.querySelector('.btn-row'));
  }

  const roCheckbox = document.getElementById('ghReadOnly');
  if (roCheckbox) roCheckbox.checked = Boolean(syncConfig.readOnly);

  document.getElementById('ghOwner').value = syncConfig.owner || '';
  document.getElementById('ghRepo').value = syncConfig.repo || '';
  document.getElementById('ghPath').value = syncConfig.path || 'tasks.json';
  document.getElementById('ghToken').value = syncConfig.token || '';

  document.getElementById('saveSyncBtn').addEventListener('click', () => {
    const roVal = roCheckbox ? roCheckbox.checked : false;
    syncConfig = {
      owner: document.getElementById('ghOwner').value.trim(),
      repo: document.getElementById('ghRepo').value.trim(),
      path: document.getElementById('ghPath').value.trim() || 'tasks.json',
      token: document.getElementById('ghToken').value.trim(),
      readOnly: roVal
    };
    localStorage.setItem(SYNC_CFG_KEY, JSON.stringify(syncConfig));
    applyReadOnlyUI();
    syncWithGitHub(!roVal);
  });

  document.getElementById('pullSyncBtn').addEventListener('click', () => syncWithGitHub(!isReadOnly()));

  // JSON Export / Import
  document.getElementById('exportJsonBtn').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `today-backup-${toDateKey()}.json`;
    a.click();
  });

  document.getElementById('importJsonInput').addEventListener('change', (e) => {
    if (isReadOnly()) return;
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const imported = JSON.parse(reader.result);
        mergeRemoteState(imported);
        saveState(true);
        renderCurrentTab();
        showToast('Backup imported', () => {});
      } catch {
        alert('Invalid JSON file.');
      }
    };
    reader.readAsText(file);
  });

  function launchConfetti() {
    const canvas = document.getElementById('confettiCanvas');
    const ctx = canvas.getContext('2d');
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
    const colors = ['#0F766E', '#2DD4BF', '#FBBF24', '#38BDF8'];
    const pieces = Array.from({ length: 48 }, () => ({
      x: canvas.width / 2,
      y: canvas.height * 0.35,
      vx: (Math.random() - 0.5) * 9,
      vy: (Math.random() - 0.8) * 9,
      size: Math.random() * 6 + 4,
      color: colors[Math.floor(Math.random() * colors.length)]
    }));

    let frame = 0;
    function step() {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      pieces.forEach((p) => {
        p.x += p.vx;
        p.y += p.vy;
        p.vy += 0.25;
        ctx.fillStyle = p.color;
        ctx.fillRect(p.x, p.y, p.size, p.size);
      });
      if (++frame < 55) requestAnimationFrame(step);
      else ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
    requestAnimationFrame(step);
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  renderToday();
  applyReadOnlyUI();
  if (syncConfig.token) syncWithGitHub(!isReadOnly());
  setInterval(renderToday, 60000);
})();
