const STORAGE_KEY = 'chitalca-state-v1';
const SETTINGS_KEY = 'chitalca-settings-v2';
const SEEDED_KEY = 'chitalca-seeded-v2';
const DB_NAME = 'chitalca-library';
const DB_VERSION = 1;
const BG_PRESETS = ['#1e2024', '#25221f', '#302d26', '#101820'];
const BG_NAMES = { '#1e2024': 'графит', '#25221f': 'шоколад', '#302d26': 'тёмный графит', '#101820': 'полночь' };
const CUSTOM_BG_DEFAULT = '#2b3038';
const DEMO_BOOKS = [
  { id: 'demo-master', title: 'Мастер и Маргарита', author: 'Михаил Булгаков', format: 'FB2', progress: 63, text: `Глава первая\n\nНикогда не разговаривайте с неизвестными.\n\nОднажды весною, в час небывало жаркого заката, в Москве, на Патриарших прудах появились два гражданина. Первый из них — приблизительно сорока лет, одетый в серый летний костюм, был маленького роста, темноволос, упитан и лыс.\n\nВторой — молодой человек в клетчатом кепе — был плечист, рыжеват, с вихрастой копной волос.\n\nПисатель и редактор спорили о том, как человек распоряжается собственной судьбой. Вечер постепенно становился прохладным, а город зажигал первые огни.\n\nИ всё это было удивительно тихо, будто сама Москва ненадолго задержала дыхание.`, cover: 'gradient-gold', updated: Date.now() - 1000 * 60 * 17 },
  { id: 'demo-dune', title: 'Дюна', author: 'Фрэнк Герберт', format: 'EPUB', progress: 27, text: `Книга первая\n\nДюна\n\nВ начале был голос. И голос говорил о пустыне, о ветре, который шёл по песку, и о людях, научившихся слушать тишину.\n\nПол покинул комнату и подошёл к окну. За стеклом лежал холодный вечер. Он думал о дороге, которая ждала его, и о доме, который уже никогда не будет прежним.\n\nКаждое решение имеет цену. Но иногда цена бездействия оказывается ещё выше.`, cover: 'gradient-blue', updated: Date.now() - 1000 * 60 * 60 * 3 }
];

const DEFAULT_STATE = {
  books: [],
  settings: { fontSize: 19, lineHeight: 1.65, font: 'sans', bg: '#1e2024', customBg: CUSTOM_BG_DEFAULT, text: '#f8ecd7', wordWrap: true, brightness: 0 },
  activeBookId: null,
  lastReaderId: null
};
let state = { books: [], settings: { ...DEFAULT_STATE.settings }, activeBookId: null, lastReaderId: null, ready: false };
let db = null;
const loadedContent = new Set();
const contentLoads = new Map();
const paginationCaches = new Map();
let view = 'library';
let chromeVisible = false;
let settingsOpen = false;
let searchStartPage = null;
let searchOriginPage = null;
let searchTimer = null;
let searchViewportLock = false;
let searchFullHeight = 0;
let searchSession = 0;
let clockTimer = null;
let batteryLevel = null;
let batteryCharging = false;
let statusBarBound = false;
let statusBarMode = null;
let statusBarAttempts = 0;
let longPressId = null;
let pressTimer = null;
let settingsDebounceTimer = null;
let colorSaveTimer = null;
let swipeStart = null;
let toastTimer = null;
let readerPageIndex = 0;
let positionedId = null;
let paginationRun = null;

const app = document.querySelector('#app');
const fileInput = document.querySelector('#file-input');

function openDatabase() {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) { reject(new Error('IndexedDB недоступен')); return; }
    let request;
    try { request = indexedDB.open(DB_NAME, DB_VERSION); }
    catch (error) { reject(error); return; }
    request.onupgradeneeded = () => {
      const database = request.result;
      ['books', 'covers', 'content'].forEach(store => { if (!database.objectStoreNames.contains(store)) database.createObjectStore(store, { keyPath: 'id' }); });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Не удалось открыть хранилище'));
    request.onblocked = () => reject(new Error('Хранилище занято другим окном'));
  });
}
function dbRequest(store, mode, action) {
  return new Promise((resolve, reject) => {
    if (!db) { reject(new Error('Хранилище недоступно')); return; }
    let request;
    try { request = action(db.transaction(store, mode).objectStore(store)); }
    catch (error) { reject(error); return; }
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Ошибка хранилища'));
  });
}
const dbGetAll = store => dbRequest(store, 'readonly', objectStore => objectStore.getAll());
const dbGet = (store, key) => dbRequest(store, 'readonly', objectStore => objectStore.get(key));
const dbPut = (store, value) => dbRequest(store, 'readwrite', objectStore => objectStore.put(value));
function deleteBookRecord(id) {
  const stores = ['books', 'covers', 'content'].filter(store => db?.objectStoreNames.contains(store));
  if (!stores.length) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(stores, 'readwrite');
    stores.forEach(store => transaction.objectStore(store).delete(id));
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error('Ошибка удаления'));
    transaction.onabort = () => reject(transaction.error || new Error('Ошибка удаления'));
  });
}
function requestPersistentStorage() {
  try { navigator.storage?.persist?.().catch(() => {}); } catch (_) {}
}
function bookMetaRecord(book) {
  return {
    id: book.id,
    title: book.title,
    author: book.author || '',
    format: book.format || '',
    progress: book.progress || 0,
    pageIndex: book.pageIndex ?? null,
    updated: book.updated || Date.now(),
    cover: book.cover || null
  };
}
async function persistBookMeta(book) { await dbPut('books', bookMetaRecord(book)); }
function persistBook(book) {
  if (!db) return Promise.reject(new Error('Хранилище недоступно'));
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(['books', 'content', 'covers'], 'readwrite');
    transaction.objectStore('books').put(bookMetaRecord(book));
    transaction.objectStore('content').put({ id: book.id, text: book.text || '', html: book.html || '', notes: book.notes || null, toc: book.toc || null });
    if (book.coverData) transaction.objectStore('covers').put({ id: book.id, data: book.coverData });
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error('Ошибка сохранения'));
    transaction.onabort = () => reject(transaction.error || new Error('Ошибка сохранения'));
  });
}
function isHexColor(value) { return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value); }
function bgLabel(color) { return BG_NAMES[color] || 'свой цвет'; }
function readLocalState() {
  let settings = { ...DEFAULT_STATE.settings };
  let activeBookId = null;
  let lastReaderId = null;
  let legacyBooks = [];
  let legacyRaw = null;
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) {
      const saved = JSON.parse(raw);
      settings = { ...settings, ...(saved?.settings || {}) };
      activeBookId = saved?.activeBookId || null;
      lastReaderId = saved?.lastReaderId || null;
    }
  } catch (_) {}
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      legacyRaw = raw;
      const saved = JSON.parse(raw);
      if (!localStorage.getItem(SETTINGS_KEY)) {
        settings = { ...settings, ...(saved?.settings || {}) };
        activeBookId = saved?.activeBookId || null;
        lastReaderId = saved?.lastReaderId || null;
      }
      if (Array.isArray(saved?.books)) legacyBooks = saved.books.filter(book => book?.id !== 'demo-notes');
    }
  } catch (_) {}
  if (!['#ffffff', '#fff7ea', '#f8ecd7', '#f0dfc3', '#e1c9a6'].includes(settings.text)) settings.text = '#f8ecd7';
  if (settings.bg === '#f0eadc' || !isHexColor(settings.bg)) settings.bg = DEFAULT_STATE.settings.bg;
  if (!isHexColor(settings.customBg)) settings.customBg = BG_PRESETS.includes(settings.bg) ? CUSTOM_BG_DEFAULT : settings.bg;
  return { settings, activeBookId, lastReaderId, legacyBooks, legacyRaw, hadLegacy: !!legacyRaw };
}
async function migrateLegacyState(local) {
  const existing = new Set((await dbGetAll('books')).map(meta => meta.id));
  for (const book of local.legacyBooks) {
    if (!book?.id) continue;
    if (existing.has(book.id)) {
      if (!local.legacyRaw) continue;
      const content = await dbGet('content', book.id);
      const cover = book.coverData ? await dbGet('covers', book.id) : true;
      if (content && cover) continue;
    }
    await persistBook(book);
  }
  if (local.legacyRaw) {
    try { localStorage.removeItem(STORAGE_KEY); } catch (_) {}
    try { localStorage.setItem(SEEDED_KEY, '1'); } catch (_) {}
  }
}
function saveState(book) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ settings: state.settings, activeBookId: state.activeBookId, lastReaderId: state.lastReaderId }));
  } catch (_) {}
  if (!db) { saveLegacyFallback(); return; }
  if (book) persistBookMeta(book).catch(error => console.warn('chitalca: не удалось сохранить прогресс', error));
}
function saveLegacyFallback() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); }
  catch (_) { showToast('Мало места на устройстве: позиция может не сохраниться'); }
}
function activeBook() { return state.books.find(book => book.id === state.activeBookId) || state.books[0]; }
async function ensureBookContent(id) {
  const book = state.books.find(item => item.id === id);
  if (!book || loadedContent.has(id)) return;
  if (!db) { loadedContent.add(id); return; }
  if (contentLoads.has(id)) { await contentLoads.get(id); return; }
  const load = (async () => {
    try {
      const record = await dbGet('content', id);
      if (record) {
        book.text = record.text || '';
        book.html = record.html || '';
        book.notes = record.notes || null;
        book.toc = record.toc || null;
      }
    } catch (error) {
      console.warn('chitalca: не удалось загрузить текст книги', error);
    }
    loadedContent.add(id);
  })();
  contentLoads.set(id, load);
  try { await load; } finally { contentLoads.delete(id); }
}
function escapeHTML(value = '') { return value.replace(/[&<>'"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[char])); }
function formatDate(ts) {
  const minutes = Math.round((Date.now() - ts) / 60000);
  if (minutes < 60) return minutes <= 1 ? 'только что' : `${minutes} мин назад`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} ч назад`;
  return `${Math.round(hours / 24)} дн назад`;
}
function showToast(message) {
  const toast = document.querySelector('#toast');
  toast.textContent = message; toast.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => toast.classList.remove('show'), 2400);
}
function coverMarkup(book) {
  if (book.coverData) return `<div class="cover placeholder"><img class="cover-art" src="${book.coverData}" alt="Обложка: ${escapeHTML(book.title)}"></div>`;
  return `<div class="cover ${book.cover || 'placeholder'}" aria-label="Нет обложки"></div>`;
}
function render() {
  if (!state.ready) { app.innerHTML = '<div class="boot-screen"><span class="reader-spinner"></span></div>'; return; }
  const searchView = document.querySelector('.search-view');
  const searchHadFocus = !!searchView && document.activeElement === searchView.querySelector('#search-input');
  if (searchView) searchView.remove();
  document.documentElement.classList.toggle('reader-open', view === 'reader');
  app.innerHTML = view === 'reader' && activeBook() ? renderReader() : renderLibrary();
  if (settingsOpen) app.insertAdjacentHTML('beforeend', renderSettings());
  bindEvents();
  if (searchView) {
    app.appendChild(searchView);
    if (searchHadFocus) requestAnimationFrame(() => { const input = searchView.querySelector('#search-input'); try { input?.focus({ preventScroll: true }); } catch (_) {} });
  }
  if (view === 'reader') { updateClock(); applyBatteryUI(); }
  syncStatusBar();
  if (view === 'reader') requestAnimationFrame(ensurePagination);
}
async function init() {
  const local = readLocalState();
  state.settings = local.settings;
  state.activeBookId = local.activeBookId;
  state.lastReaderId = local.lastReaderId;
  let dbReady = false;
  try {
    db = await openDatabase();
    dbReady = true;
    requestPersistentStorage();
  } catch (error) {
    db = null;
    console.warn('chitalca: постоянное хранилище недоступно, используется localStorage', error);
  }
  if (dbReady) {
    try {
      try { await migrateLegacyState(local); }
      catch (error) { console.warn('chitalca: миграция библиотеки не завершена', error); }
      const metas = await dbGetAll('books');
      const covers = new Map((await dbGetAll('covers')).map(row => [row.id, row.data]));
      state.books = metas.map(meta => ({ ...meta, coverData: covers.get(meta.id) || null }));
    } catch (error) {
      console.warn('chitalca: не удалось прочитать библиотеку', error);
      state.books = [];
    }
    const known = new Set(state.books.map(book => book.id));
    for (const book of local.legacyBooks) {
      if (!book?.id || known.has(book.id)) continue;
      state.books.push(book);
      loadedContent.add(book.id);
      if (dbReady) persistBook(book).catch(error => console.warn('chitalca: не удалось сохранить старую книгу', error));
    }
  } else {
    state.books = Array.isArray(local.legacyBooks) ? local.legacyBooks.slice() : [];
    state.books.forEach(book => loadedContent.add(book.id));
  }
  if (state.books.some(book => book.id === 'demo-notes')) {
    state.books = state.books.filter(book => book.id !== 'demo-notes');
    if (state.activeBookId === 'demo-notes') state.activeBookId = null;
    if (state.lastReaderId === 'demo-notes') state.lastReaderId = null;
    loadedContent.delete('demo-notes');
    paginationCaches.delete('demo-notes');
    if (dbReady) {
      try { await deleteBookRecord('demo-notes'); }
      catch (error) { console.warn('chitalca: не удалось удалить демо-книгу', error); }
    }
    saveState();
  }
  let seeded = false;
  try { seeded = !!localStorage.getItem(SEEDED_KEY); } catch (_) {}
  if (!state.books.length && !local.hadLegacy && !seeded) {
    state.books = typeof structuredClone === 'function' ? structuredClone(DEMO_BOOKS) : JSON.parse(JSON.stringify(DEMO_BOOKS));
    state.books.forEach(book => loadedContent.add(book.id));
    if (dbReady) {
      for (const book of state.books) {
        try { await persistBook(book); }
        catch (error) { console.warn('chitalca: не удалось сохранить стартовую книгу', error); }
      }
    }
    try { localStorage.setItem(SEEDED_KEY, '1'); } catch (_) {}
  }
  state.ready = true;
  if (!state.books.some(book => book.id === state.activeBookId)) state.activeBookId = null;
  if (!state.books.some(book => book.id === state.lastReaderId)) state.lastReaderId = null;
  view = state.activeBookId ? 'reader' : 'library';
  if (view === 'reader') { readerPageIndex = activeBook()?.pageIndex ?? 0; positionedId = null; }
  render();
  if (view === 'reader' && state.activeBookId) {
    await ensureBookContent(state.activeBookId);
    if (state.activeBookId) {
      readerPageIndex = activeBook()?.pageIndex ?? 0;
      positionedId = null;
      render();
    }
  }
}
function renderLibrary() {
  const books = [...state.books].sort((a, b) => b.updated - a.updated);
  return `<main class="app-shell library">
    <header class="library-header"><div><div class="eyebrow">Твоя библиотека</div><h1>Читалка</h1></div><div class="book-count">${books.length} ${plural(books.length, 'книга', 'книги', 'книг')}</div></header>
    <section class="book-list" aria-label="Книги">
      ${books.length ? books.map(renderBookCard).join('') : `<div class="empty-state"><strong>Библиотека пока пуста</strong><p>Добавь первую книгу через кнопку «+».<br>Поддерживаются FB2, EPUB, TXT и DOCX.</p></div>`}
    </section>
    <div class="library-footnote">Все файлы и прогресс остаются на этом устройстве</div>
    <button class="fab" id="add-book" aria-label="Добавить книгу"><svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg></button>
  </main>`;
}
function renderBookCard(book) {
  const done = book.progress >= 100;
  const selected = longPressId === book.id;
  return `<article class="book-card ${selected ? 'long-pressed' : ''}" data-book-id="${book.id}">
    ${coverMarkup(book)}
    <div class="book-info"><div class="book-title">${escapeHTML(book.title)}</div><div class="book-author">${escapeHTML(book.author || 'Неизвестный автор')}</div><div class="book-meta"><div class="progress-line"><span class="${done ? 'done' : ''}" style="width:${book.progress}%"></span></div><span>${formatDate(book.updated)}</span></div></div>
    <div class="progress-value ${done ? 'done' : ''}">${book.progress}%</div>
    ${selected ? `<div class="delete-action"><button class="cancel cancel-delete" data-book-id="${book.id}">Отмена</button><button class="confirm-delete" data-book-id="${book.id}">Удалить</button></div>` : ''}
  </article>`;
}
function renderReader() {
  const book = activeBook();
  const settings = state.settings;
  const loaded = loadedContent.has(book.id);
  const cache = currentPagination(book);
  const isHtml = loaded && !!book.html;
  const pages = cache?.pages || [''];
  const pageIndex = cache ? Math.min(Math.max(readerPageIndex, 0), pages.length - 1) : 0;
  const progress = cache && pages.length ? (pages.length <= 1 ? 100 : Math.round((pageIndex / (pages.length - 1)) * 100)) : Math.round(book.progress || 0);
  const raw = pages[pageIndex] || '';
  const paragraphs = !loaded || !raw ? '' : (isHtml ? raw : formatPage(raw, pageIndex === 0));
  const waiting = !loaded || !cache;
  return `<main class="app-shell reader ${chromeVisible ? 'chrome-visible' : ''}" style="--reader-size:${settings.fontSize}px;--reader-lh:${settings.lineHeight};--reader-bg:${settings.bg};--reader-text:${settings.text};--reader-font:${settings.font === 'serif' ? 'Georgia, serif' : 'Arial, sans-serif'}">
    <section class="reader-stage" id="reader-stage"><div class="reader-copy ${settings.wordWrap ? 'word-wrap' : ''}" id="reader-copy">${paragraphs}</div></section>
    <div class="reader-statusbar" aria-hidden="true"><span class="reader-clock" id="reader-clock"></span><span class="reader-battery" id="reader-battery"><span class="battery-icon"><span class="battery-shell"><span class="battery-fill" id="reader-battery-fill"></span></span></span><span id="reader-battery-text"></span></span></div>
    ${waiting ? '<div class="reader-loading" aria-hidden="true"><span class="reader-spinner"></span></div>' : ''}
    <div class="reader-chrome"><header class="reader-topbar"><div class="reader-topbar-pill"><button class="back-btn" id="back-library" aria-label="Назад в библиотеку"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.5 5.5 8 12l6.5 6.5"/></svg></button><div class="reader-title">${escapeHTML(book.title)}</div></div></header><footer class="reader-bottom"><button class="search-pill" id="open-search" aria-label="Поиск"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4 4"/></svg></button><button class="settings-pill" id="open-settings">Настройки</button><button class="toc-pill" id="open-toc" aria-label="Оглавление"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg></button>${searchOriginPage != null ? '<button class="search-back" id="search-back" aria-label="Вернуться к странице поиска"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg><span>Назад</span></button>' : ''}</footer></div>
    <div class="page-progress">${progress}%</div>
    <div class="brightness-indicator" id="brightness-indicator">☀ ${Math.round((1 - settings.brightness) * 100)}%</div><div class="brightness-overlay" style="opacity:${settings.brightness}"></div>
  </main>`;
}
function renderSettings() {
  const s = state.settings;
  return `<div class="modal-backdrop" id="settings-backdrop"><section class="settings-modal" role="dialog" aria-modal="true" aria-label="Настройки чтения">
    <header class="modal-head"><h2>Настройки чтения</h2><button class="close-btn" id="close-settings" aria-label="Закрыть">×</button></header>
    <div class="setting-block"><div class="setting-label"><span>Размер шрифта</span><span class="setting-caption">${s.fontSize}px</span></div><div class="size-control"><button class="round-control" id="font-minus">−</button><input class="font-number" id="font-size" type="number" min="10" max="34" value="${s.fontSize}" aria-label="Размер шрифта"><button class="round-control" id="font-plus">+</button></div></div>
    <div class="setting-block"><div class="setting-label"><span>Расстояние между строк</span><span class="setting-caption">${Number(s.lineHeight).toFixed(2)}</span></div><div class="size-control"><button class="round-control" id="lh-minus">−</button><input class="font-number" id="line-height" type="number" min="1.2" max="2.4" step="0.05" value="${s.lineHeight}" aria-label="Расстояние между строк"><button class="round-control" id="lh-plus">+</button></div></div>
    <div class="setting-block"><div class="setting-label"><span>Фон страницы</span><span class="setting-caption" data-bg-caption>${bgLabel(s.bg)}</span></div><div class="swatches">${BG_PRESETS.map(color => `<button type="button" class="swatch ${s.bg === color ? 'active' : ''}" data-bg="${color}" style="background:${color}" aria-label="${BG_NAMES[color]}"></button>`).join('')}<label class="swatch custom-swatch ${s.bg === s.customBg && !BG_PRESETS.includes(s.bg) ? 'active' : ''}" aria-label="Свой цвет"><input class="custom-color" id="custom-color" type="color" value="${s.customBg || CUSTOM_BG_DEFAULT}" aria-label="Выбрать свой цвет"></label></div></div>
    <div class="setting-block"><div class="setting-label"><span>Цвет текста</span><span class="setting-caption">от белого к молочному</span></div><div class="swatches"><button type="button" class="swatch ${s.text === '#ffffff' ? 'active' : ''}" data-text="#ffffff" style="background:#ffffff" aria-label="Чисто белый"></button><button type="button" class="swatch ${s.text === '#fff7ea' ? 'active' : ''}" data-text="#fff7ea" style="background:#fff7ea" aria-label="Слоновая кость"></button><button type="button" class="swatch ${s.text === '#f8ecd7' ? 'active' : ''}" data-text="#f8ecd7" style="background:#f8ecd7" aria-label="Молочный"></button><button type="button" class="swatch ${s.text === '#f0dfc3' ? 'active' : ''}" data-text="#f0dfc3" style="background:#f0dfc3" aria-label="Светло-бежевый"></button><button type="button" class="swatch ${s.text === '#e1c9a6' ? 'active' : ''}" data-text="#e1c9a6" style="background:#e1c9a6" aria-label="Тёмно-бежевый"></button></div></div>
    <div class="setting-block"><div class="setting-label"><span>Шрифт</span><span class="setting-caption">${s.font === 'serif' ? 'с засечками' : 'без засечек'}</span></div><div class="font-options"><button class="font-option sans ${s.font === 'sans' ? 'active' : ''}" data-font="sans">Aa <small>Arial · без засечек</small></button><button class="font-option serif ${s.font === 'serif' ? 'active' : ''}" data-font="serif">Aa <small>Georgia · с засечками</small></button></div></div>
    <div class="setting-block toggle-row"><div><div class="setting-label">Переносить по словам</div><div class="setting-caption">Целые слова не разрываются на строках</div></div><label class="toggle"><input id="word-wrap" type="checkbox" ${s.wordWrap ? 'checked' : ''}><span class="toggle-track"></span></label></div>
    <div class="setting-block file-note">Свайп вверх/вниз в тексте меняет яркость только внутри приложения. После выхода она вернётся к системной.</div><button class="modal-done" id="done-settings">Готово</button>
  </section></div>`;
}
function plural(n, one, few, many) { const m = n % 10, h = n % 100; return m === 1 && h !== 11 ? one : m >= 2 && m <= 4 && (h < 10 || h >= 20) ? few : many; }
function clampLineHeight(value) { return Math.min(2.4, Math.max(1.2, Math.round((Number(value) || 1.65) * 20) / 20)); }
function openReader(id, { push = true } = {}) {
  const book = state.books.find(item => item.id === id); if (!book) return;
  searchOriginPage = null;
  searchStartPage = null;
  readerPageIndex = book.pageIndex ?? 0;
  positionedId = null;
  state.activeBookId = id; state.lastReaderId = id; book.updated = Date.now(); saveState(book); view = 'reader'; chromeVisible = false; longPressId = null;
  if (push) history.pushState({ view: 'reader', id }, '', `#reader-${id}`);
  else history.replaceState({ view: 'reader', id }, '', `#reader-${id}`);
  render();
  if (!loadedContent.has(id)) {
    ensureBookContent(id).then(() => {
      if (state.activeBookId !== id) return;
      readerPageIndex = book.pageIndex ?? 0;
      positionedId = null;
      render();
    });
  }
}
function openLibrary({ push = true } = {}) {
  searchOriginPage = null;
  searchStartPage = null;
  state.activeBookId = null; positionedId = null; saveState(); view = 'library'; settingsOpen = false; chromeVisible = false;
  if (push) history.pushState({ view: 'library' }, '', '#library');
  else history.replaceState({ view: 'library' }, '', '#library');
  render();
}
function minimizeApp() {
  const nativeApp = window.Capacitor?.Plugins?.App;
  if (nativeApp && typeof nativeApp.minimizeApp === 'function') {
    try { nativeApp.minimizeApp().catch(() => {}); } catch (_) {}
  }
}
function navigateBack() {
  if (document.querySelector('.search-view')) { closeSearch(); return true; }
  if (document.querySelector('.toc-popup')) { closeToc(); return true; }
  if (settingsOpen) { settingsOpen = false; flushPendingSettingsApply(); render(); return true; }
  if (view === 'reader') { minimizeApp(); return true; }
  if (state.lastReaderId && state.books.some(book => book.id === state.lastReaderId)) { openReader(state.lastReaderId, { push: false }); return true; }
  minimizeApp();
  return false;
}
function paintReaderColors() {
  const reader = document.querySelector('.reader');
  if (!reader) return;
  reader.style.setProperty('--reader-bg', state.settings.bg);
  reader.style.setProperty('--reader-text', state.settings.text);
}
function updateBackgroundSelection() {
  document.querySelectorAll('[data-bg]').forEach(btn => btn.classList.toggle('active', btn.dataset.bg === state.settings.bg));
  const custom = document.querySelector('.custom-swatch');
  if (custom) custom.classList.toggle('active', state.settings.bg === state.settings.customBg && !BG_PRESETS.includes(state.settings.bg));
  const caption = document.querySelector('[data-bg-caption]');
  if (caption) caption.textContent = bgLabel(state.settings.bg);
}
function updateTextSelection() {
  document.querySelectorAll('[data-text]').forEach(btn => btn.classList.toggle('active', btn.dataset.text === state.settings.text));
}
function saveSettingsSoon() {
  if (colorSaveTimer) clearTimeout(colorSaveTimer);
  colorSaveTimer = setTimeout(() => { colorSaveTimer = null; saveState(); }, 180);
}
function setBackground(value) {
  state.settings.bg = value;
  paintReaderColors();
  updateBackgroundSelection();
  saveState();
}
function setCustomBackground(value, persist) {
  state.settings.customBg = value;
  state.settings.bg = value;
  const input = document.querySelector('#custom-color');
  if (input && input.value !== value) input.value = value;
  paintReaderColors();
  updateBackgroundSelection();
  if (persist) saveState(); else saveSettingsSoon();
}
function setTextColor(value) {
  state.settings.text = value;
  paintReaderColors();
  updateTextSelection();
  saveState();
}
function tocEntriesFor(book) {
  if (!book) return [];
  if (Array.isArray(book.toc) && book.toc.length) return book.toc;
  if (!book.html) return [];
  const cache = paginationCaches.get(book.id);
  if (!cache) return [];
  const holder = document.createElement('div');
  const found = [];
  cache.pages.forEach((html, page) => {
    holder.innerHTML = html;
    holder.querySelectorAll('h1,h2,h3,h4').forEach(heading => {
      const title = heading.textContent.trim().replace(/\s+/g, ' ');
      if (title) found.push({ title, tag: Number(heading.tagName[1]) || 1, page });
    });
  });
  const minTag = found.length ? Math.min(...found.map(item => item.tag)) : 1;
  return found.map(item => ({ title: item.title, level: Math.max(0, item.tag - minTag), page: item.page }));
}
function resolveTocPage(book, entry) {
  if (entry.page != null) return entry.page;
  const cache = paginationCaches.get(book.id);
  if (!cache) return null;
  if (entry.anchor && cache.tocPages && cache.tocPages[entry.anchor] != null) return cache.tocPages[entry.anchor];
  if (entry.anchor) {
    const needle = `data-toc="${entry.anchor}"`;
    const index = cache.pages.findIndex(html => html.includes(needle));
    if (index >= 0) return index;
  }
  const title = (entry.title || '').trim();
  if (title) {
    const index = cache.pages.findIndex(html => htmlToText(html).includes(title));
    if (index >= 0) return index;
  }
  return null;
}
function goToPage(page) {
  const book = activeBook();
  const cache = paginationCaches.get(book.id);
  if (!book || !cache) return;
  const index = Math.max(0, Math.min(cache.pages.length - 1, page));
  readerPageIndex = index;
  book.pageIndex = index;
  book.progress = cache.pages.length <= 1 ? 100 : Math.round((index / (cache.pages.length - 1)) * 100);
  book.updated = Date.now();
  saveState(book);
  render();
}
function closeToc() {
  document.querySelector('.toc-popup')?.remove();
}
function openToc() {
  const book = activeBook();
  const entries = tocEntriesFor(book);
  if (!entries.length) { showToast('В этой книге нет оглавления'); return; }
  const resolved = entries.map(entry => ({ ...entry, page: resolveTocPage(book, entry) }));
  let currentIndex = -1;
  resolved.forEach((entry, index) => { if (entry.page != null && entry.page <= readerPageIndex) currentIndex = index; });
  closeToc();
  const overlay = document.createElement('div');
  overlay.className = 'toc-popup';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', 'Оглавление');
  const items = resolved.map((entry, index) => {
    const level = Math.min(Math.max(Number(entry.level) || 0, 0), 4);
    const classes = `toc-item${index === currentIndex ? ' current' : ''}`;
    const missing = entry.page == null ? ' data-missing="true"' : '';
    return `<button type="button" class="${classes}" data-toc-index="${index}" data-level="${level}"${missing}>${escapeHTML(entry.title)}</button>`;
  }).join('');
  overlay.innerHTML = `<section class="toc-sheet"><header class="toc-head"><h2>Оглавление</h2><button type="button" class="toc-close" aria-label="Закрыть">×</button></header><div class="toc-list">${items}</div></section>`;
  document.querySelector('#app').appendChild(overlay);
  requestAnimationFrame(() => overlay.querySelector('.toc-item.current')?.scrollIntoView({ block: 'center' }));
  overlay.addEventListener('click', event => {
    if (event.target === overlay || event.target.closest('.toc-close')) { closeToc(); return; }
    const item = event.target.closest('.toc-item');
    if (!item) return;
    const entry = resolved[Number(item.dataset.tocIndex)];
    if (!entry) return;
    if (entry.page == null) { showToast('Не удалось найти эту главу'); return; }
    closeToc();
    goToPage(entry.page);
  });
}
function searchTextsFor(book, cache) {
  if (!cache.searchTexts) {
    cache.searchTexts = cache.pages.map(page => (book.html ? htmlToText(page) : page).replace(/\s+/g, ' ').trim());
    cache.searchLower = cache.searchTexts.map(text => text.toLowerCase());
  }
  return cache.searchTexts;
}
function searchSnippet(text, index, length) {
  let start = Math.max(0, index - 45);
  let end = Math.min(text.length, index + length + 80);
  if (start > 0) {
    const space = text.lastIndexOf(' ', start);
    if (space >= 0 && space > index - 100) start = space + 1;
  }
  if (end < text.length) {
    const space = text.indexOf(' ', end);
    if (space >= 0 && space < index + length + 120) end = space;
  }
  return `${start > 0 ? '…' : ''}${escapeHTML(text.slice(start, index))}<mark>${escapeHTML(text.slice(index, index + length))}</mark>${escapeHTML(text.slice(index + length, end))}${end < text.length ? '…' : ''}`;
}
function runSearch(overlay, rawQuery) {
  const list = overlay.querySelector('.search-results');
  const query = (rawQuery || '').trim().replace(/\s+/g, ' ');
  if (!query) { overlay.__searchResults = []; list.innerHTML = ''; return; }
  if (query.length < 2) { overlay.__searchResults = []; list.innerHTML = '<div class="search-empty">Введите хотя бы два символа</div>'; return; }
  const book = activeBook();
  const cache = book ? paginationCaches.get(book.id) : null;
  if (!cache) { overlay.__searchResults = []; list.innerHTML = '<div class="search-empty">Текст книги ещё не готов</div>'; return; }
  const texts = searchTextsFor(book, cache);
  const needle = query.toLowerCase();
  const results = [];
  for (let page = 0; page < texts.length && results.length < 100; page++) {
    const lower = cache.searchLower[page];
    let from = 0;
    let perPage = 0;
    while (perPage < 3 && results.length < 100) {
      const index = lower.indexOf(needle, from);
      if (index < 0) break;
      results.push({ page, html: searchSnippet(texts[page], index, query.length) });
      perPage += 1;
      from = index + Math.max(1, needle.length);
    }
  }
  overlay.__searchResults = results;
  if (!results.length) { list.innerHTML = '<div class="search-empty">Ничего не найдено</div>'; return; }
  list.innerHTML = results.map((result, index) => `<button type="button" class="search-result" data-result-index="${index}"><span class="search-result-page">стр. ${result.page + 1}</span>${result.html}</button>`).join('');
}
function releaseSearchViewport(session, callback) {
  const target = searchFullHeight || window.innerHeight;
  const started = Date.now();
  const wait = () => {
    if (session !== searchSession) return;
    if (window.innerHeight >= target - 2 || Date.now() - started > 900) {
      searchViewportLock = false;
      callback?.();
      return;
    }
    setTimeout(wait, 40);
  };
  wait();
}
function removeSearchView() {
  clearTimeout(searchTimer);
  const searchView = document.querySelector('.search-view');
  if (!searchView) return 0;
  const session = searchView.__session || searchSession;
  searchView.querySelector('#search-input')?.blur();
  searchView.remove();
  return session;
}
function closeSearch() {
  const session = removeSearchView();
  if (!session) return;
  searchStartPage = null;
  releaseSearchViewport(session, () => {
    if (view === 'reader' && activeBook() && !currentPagination(activeBook())) {
      paginationCaches.clear();
      positionedId = null;
      render();
    }
  });
}
function selectSearchResult(page) {
  const origin = searchStartPage ?? readerPageIndex;
  const session = removeSearchView();
  if (!session) return;
  searchStartPage = null;
  searchOriginPage = origin;
  releaseSearchViewport(session, () => {
    chromeVisible = true;
    goToPage(page);
  });
}
function returnFromSearch() {
  if (searchOriginPage == null) return;
  const targetPage = searchOriginPage;
  searchOriginPage = null;
  searchStartPage = null;
  chromeVisible = true;
  goToPage(targetPage);
}
function openSearch() {
  closeSearch();
  searchStartPage = readerPageIndex;
  searchFullHeight = window.innerHeight;
  searchViewportLock = true;
  const session = ++searchSession;
  const overlay = document.createElement('div');
  overlay.className = 'search-view';
  overlay.__session = session;
  overlay.style.setProperty('--search-bg', state.settings.bg);
  overlay.style.setProperty('--search-text', state.settings.text);
  overlay.innerHTML = `<header class="search-head"><button type="button" class="search-exit" id="search-exit" aria-label="Закрыть поиск"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg></button><div class="search-field"><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4 4"/></svg><input id="search-input" type="search" inputmode="search" enterkeyhint="search" autocomplete="off" autocorrect="off" spellcheck="false" placeholder="Поиск по книге" aria-label="Поиск по книге"><button type="button" class="search-clear" id="search-clear" aria-label="Очистить">×</button></div></header><div class="search-results" id="search-results"></div>`;
  document.querySelector('#app').appendChild(overlay);
  const input = overlay.querySelector('#search-input');
  const list = overlay.querySelector('.search-results');
  const clearResults = () => { overlay.__searchResults = []; list.innerHTML = ''; };
  input.addEventListener('input', () => {
    clearTimeout(searchTimer);
    const query = input.value.trim();
    if (!query) { clearResults(); return; }
    searchTimer = setTimeout(() => runSearch(overlay, query), 280);
  });
  input.addEventListener('keydown', event => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    clearTimeout(searchTimer);
    runSearch(overlay, input.value);
  });
  overlay.querySelector('#search-exit').addEventListener('click', closeSearch);
  overlay.querySelector('#search-clear').addEventListener('click', () => { input.value = ''; clearResults(); input.focus(); });
  list.addEventListener('click', event => {
    const row = event.target.closest('.search-result');
    if (!row) return;
    const result = overlay.__searchResults?.[Number(row.dataset.resultIndex)];
    if (result) selectSearchResult(result.page);
  });
  requestAnimationFrame(() => { try { input.focus({ preventScroll: true }); } catch (_) { input.focus(); } });
}
function scheduleSettingsApply() {
  if (settingsDebounceTimer != null) clearTimeout(settingsDebounceTimer);
  settingsDebounceTimer = setTimeout(() => { settingsDebounceTimer = null; saveState(); requestAnimationFrame(ensurePagination); }, 400);
}
function flushPendingSettingsApply() {
  if (settingsDebounceTimer != null) { clearTimeout(settingsDebounceTimer); settingsDebounceTimer = null; saveState(); }
}
function updateSizeControlUI() {
  const backdrop = document.querySelector('#settings-backdrop');
  if (!backdrop) return;
  const blocks = backdrop.querySelectorAll('.setting-block');
  if (blocks[0]) blocks[0].querySelector('.setting-caption').textContent = `${state.settings.fontSize}px`;
  if (blocks[1]) blocks[1].querySelector('.setting-caption').textContent = Number(state.settings.lineHeight).toFixed(2);
  const fs = backdrop.querySelector('#font-size'); if (fs) fs.value = state.settings.fontSize;
  const lh = backdrop.querySelector('#line-height'); if (lh) lh.value = state.settings.lineHeight;
}
function setFontSizeDebounced(value) {
  state.settings.fontSize = value;
  const reader = document.querySelector('.reader');
  if (reader) reader.style.setProperty('--reader-size', `${value}px`);
  updateSizeControlUI();
  scheduleSettingsApply();
}
function setLineHeightDebounced(value) {
  state.settings.lineHeight = value;
  const reader = document.querySelector('.reader');
  if (reader) reader.style.setProperty('--reader-lh', value);
  updateSizeControlUI();
  scheduleSettingsApply();
}
function setFontDebounced(value) {
  state.settings.font = value;
  const reader = document.querySelector('.reader');
  if (reader) reader.style.setProperty('--reader-font', value === 'serif' ? 'Georgia, serif' : 'Arial, sans-serif');
  const backdrop = document.querySelector('#settings-backdrop');
  if (backdrop) {
    backdrop.querySelectorAll('[data-font]').forEach(btn => btn.classList.toggle('active', btn.dataset.font === value));
    const caption = backdrop.querySelectorAll('.setting-block')[4]?.querySelector('.setting-caption');
    if (caption) caption.textContent = value === 'serif' ? 'с засечками' : 'без засечек';
  }
  scheduleSettingsApply();
}
function setWordWrapDebounced(value) {
  state.settings.wordWrap = value;
  const copy = document.querySelector('#reader-copy');
  if (copy) copy.classList.toggle('word-wrap', !!value);
  scheduleSettingsApply();
}
function closeImageViewer() { document.querySelector('.img-viewer')?.remove(); }
function openImageViewer(src) {
  closeImageViewer();
  const overlay = document.createElement('div');
  overlay.className = 'img-viewer';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', 'Просмотр изображения');
  overlay.innerHTML = `<button class="img-viewer-close" type="button" aria-label="Закрыть">×</button><div class="img-viewer-view"><img src="${escapeHTML(src)}" alt="" draggable="false"></div>`;
  document.querySelector('#app').appendChild(overlay);
  const img = overlay.querySelector('img');
  const view = overlay.querySelector('.img-viewer-view');
  const pointers = new Map();
  let scale = 1, tx = 0, ty = 0, renderedTx = 0, renderedTy = 0;
  let pinchBase = null, pinchMid0 = null, panStart = null, panBase = null, movedFlag = false;
  let lastTap = 0, lastTapTarget = null;
  let zoomAnim = null, applyScheduled = false, applyRaf = 0;
  const clampValue = (value, min, max) => Math.max(min, Math.min(max, value));
  const apply = () => { view.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`; renderedTx = tx; renderedTy = ty; };
  const flushApply = () => { applyScheduled = false; clampPan(); apply(); };
  const scheduleApply = () => { if (applyScheduled) return; applyScheduled = true; applyRaf = requestAnimationFrame(flushApply); };
  const cancelZoomAnim = () => { if (zoomAnim) { try { zoomAnim.cancel(); } catch (_) {} zoomAnim = null; } };
  const clampPan = () => {
    if (scale <= 1) { tx = 0; ty = 0; return; }
    const w = img.clientWidth || img.naturalWidth || 1, h = img.clientHeight || img.naturalHeight || 1;
    const sw = w * scale, sh = h * scale, vw = window.innerWidth, vh = window.innerHeight;
    const rect = view.getBoundingClientRect();
    const Lx = rect.left - renderedTx, Ly = rect.top - renderedTy;
    tx = sw <= vw ? (vw - sw) / 2 - Lx : clampValue(tx, vw - sw - Lx, -Lx);
    ty = sh <= vh ? (vh - sh) / 2 - Ly : clampValue(ty, vh - sh - Ly, -Ly);
  };
  const doubleTapZoom = point => {
    cancelZoomAnim();
    if (applyScheduled) { cancelAnimationFrame(applyRaf); applyScheduled = false; clampPan(); apply(); }
    const s1 = scale === 1 ? 2 : 1;
    const from = view.style.transform || 'translate(0px, 0px) scale(1)';
    const rect = view.getBoundingClientRect();
    const Lx = rect.left - tx, Ly = rect.top - ty;
    const k = s1 / scale;
    if (s1 === 1) { scale = 1; tx = 0; ty = 0; }
    else { scale = s1; tx = (point.x - Lx) * (1 - k) + tx * k; ty = (point.y - Ly) * (1 - k) + ty * k; clampPan(); }
    apply();
    try {
      zoomAnim = view.animate(
        [{ transform: from }, { transform: `translate(${tx}px, ${ty}px) scale(${scale})` }],
        { duration: 180, easing: 'ease-out' }
      );
      zoomAnim.onfinish = () => { zoomAnim = null; };
    } catch (_) {}
  };
  overlay.addEventListener('pointerdown', e => {
    if (e.target.closest('.img-viewer-close')) return;
    e.preventDefault();
    try { overlay.setPointerCapture(e.pointerId); } catch (_) {}
    cancelZoomAnim();
    const point = { x: e.clientX, y: e.clientY, target: e.target };
    pointers.set(e.pointerId, point);
    if (pointers.size === 1) {
      const onImg = e.target === img;
      const now = Date.now();
      if (onImg && lastTapTarget === 'img' && lastTap > 0 && now - lastTap <= 300) { doubleTapZoom(point); lastTap = 0; lastTapTarget = null; }
      else { lastTap = now; lastTapTarget = onImg ? 'img' : 'backdrop'; }
      panStart = { x: e.clientX, y: e.clientY }; panBase = { tx, ty };
    } else if (pointers.size === 2) {
      lastTap = 0; lastTapTarget = null;
      const pts = [...pointers.values()];
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      if (dist > 0) pinchBase = { scale, tx, ty, dist };
      pinchMid0 = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
      panStart = null;
    }
  });
  overlay.addEventListener('pointermove', e => {
    const point = pointers.get(e.pointerId);
    if (!point) return;
    point.x = e.clientX; point.y = e.clientY;
    cancelZoomAnim();
    if (pointers.size >= 2 && pinchBase) {
      const pts = [...pointers.values()];
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      if (dist > 0) {
        const next = clampValue(pinchBase.scale * dist / pinchBase.dist, 1, 4);
        const k = next / pinchBase.scale;
        const mid = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
        scale = next;
        tx = mid.x - pinchMid0.x * k + pinchBase.tx * k;
        ty = mid.y - pinchMid0.y * k + pinchBase.ty * k;
        scheduleApply();
      }
      movedFlag = true;
    } else if (pointers.size === 1 && panStart) {
      tx = panBase.tx + (point.x - panStart.x);
      ty = panBase.ty + (point.y - panStart.y);
      scheduleApply();
      if (Math.abs(point.x - panStart.x) + Math.abs(point.y - panStart.y) > 8) { movedFlag = true; lastTap = 0; lastTapTarget = null; }
    }
  });
  overlay.addEventListener('pointerup', e => {
    const point = pointers.get(e.pointerId);
    pointers.delete(e.pointerId);
    if (pointers.size === 1) {
      const remaining = [...pointers.values()][0];
      panStart = { x: remaining.x, y: remaining.y }; panBase = { tx, ty };
      pinchBase = null; pinchMid0 = null;
    }
    if (pointers.size === 0) {
      pinchBase = null; pinchMid0 = null; panStart = null;
      if (point?.target === overlay && !movedFlag) closeImageViewer();
      movedFlag = false;
    }
  });
  overlay.addEventListener('pointercancel', e => {
    pointers.delete(e.pointerId);
    if (pointers.size === 0) { pinchBase = null; pinchMid0 = null; panStart = null; movedFlag = false; }
  });
  overlay.addEventListener('contextmenu', e => e.preventDefault());
  overlay.querySelector('.img-viewer-close').addEventListener('click', closeImageViewer);
}
function closeNotePopup() { document.querySelector('.note-popup')?.remove(); }
function openNotePopup(noteId) {
  closeNotePopup();
  const content = activeBook()?.notes?.[noteId] || '';
  if (!content) { showToast('Сноска не найдена'); return; }
  const overlay = document.createElement('div');
  overlay.className = 'note-popup';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', 'Сноска');
  overlay.innerHTML = `<div class="note-popup-sheet"><button class="note-popup-close" type="button" aria-label="Закрыть">×</button><div class="note-popup-body">${content}</div></div>`;
  document.querySelector('#app').appendChild(overlay);
  overlay.addEventListener('click', e => {
    if (e.target.closest('.note-popup-close')) { closeNotePopup(); return; }
    if (e.target === overlay) closeNotePopup();
  });
}
function bindEvents() {
  document.querySelector('#add-book')?.addEventListener('click', () => fileInput.click());
  document.querySelectorAll('.book-card').forEach(card => {
    const id = card.dataset.bookId;
    card.addEventListener('pointerdown', () => { clearTimeout(pressTimer); pressTimer = setTimeout(() => { longPressId = id; render(); showToast('Книга выбрана'); }, 550); });
    card.addEventListener('pointerup', () => clearTimeout(pressTimer)); card.addEventListener('pointerleave', () => clearTimeout(pressTimer));
    card.addEventListener('click', event => { if (event.target.closest('button') || longPressId) return; openReader(id); });
  });
  document.querySelectorAll('.confirm-delete').forEach(btn => btn.addEventListener('click', () => {
    const id = btn.dataset.bookId;
    state.books = state.books.filter(book => book.id !== id);
    if (state.activeBookId === id) state.activeBookId = null;
    paginationCaches.delete(id);
    loadedContent.delete(id);
    deleteBookRecord(id).catch(error => console.warn('chitalca: не удалось удалить книгу из хранилища', error));
    saveState(); longPressId = null; render(); showToast('Книга удалена из библиотеки');
  }));
  document.querySelectorAll('.cancel-delete').forEach(btn => btn.addEventListener('click', () => { longPressId = null; render(); }));
  document.querySelector('#back-library')?.addEventListener('click', () => openLibrary());
  document.querySelector('#open-settings')?.addEventListener('click', () => { settingsOpen = true; render(); });
  document.querySelector('#open-search')?.addEventListener('click', openSearch);
  document.querySelector('#search-back')?.addEventListener('click', returnFromSearch);
  document.querySelector('#open-toc')?.addEventListener('click', openToc);
  document.querySelector('#close-settings')?.addEventListener('click', () => { settingsOpen = false; flushPendingSettingsApply(); render(); });
  document.querySelector('#done-settings')?.addEventListener('click', () => { settingsOpen = false; flushPendingSettingsApply(); render(); });
  document.querySelector('#settings-backdrop')?.addEventListener('click', e => { if (e.target.id === 'settings-backdrop') { settingsOpen = false; flushPendingSettingsApply(); render(); } });
  document.querySelector('#font-minus')?.addEventListener('click', () => setFontSizeDebounced(Math.max(10, state.settings.fontSize - 1)));
  document.querySelector('#font-plus')?.addEventListener('click', () => setFontSizeDebounced(Math.min(34, state.settings.fontSize + 1)));
  document.querySelector('#font-size')?.addEventListener('change', e => setFontSizeDebounced(Math.min(34, Math.max(10, Number(e.target.value) || 19))));
  document.querySelector('#lh-minus')?.addEventListener('click', () => setLineHeightDebounced(clampLineHeight(state.settings.lineHeight - 0.05)));
  document.querySelector('#lh-plus')?.addEventListener('click', () => setLineHeightDebounced(clampLineHeight(state.settings.lineHeight + 0.05)));
  document.querySelector('#line-height')?.addEventListener('change', e => setLineHeightDebounced(clampLineHeight(e.target.value)));
  document.querySelectorAll('[data-bg]').forEach(btn => btn.addEventListener('click', () => setBackground(btn.dataset.bg)));
  const customColor = document.querySelector('#custom-color');
  customColor?.addEventListener('input', e => setCustomBackground(e.target.value, false));
  customColor?.addEventListener('change', e => setCustomBackground(e.target.value, true));
  document.querySelectorAll('[data-text]').forEach(btn => btn.addEventListener('click', () => setTextColor(btn.dataset.text)));
  document.querySelectorAll('[data-font]').forEach(btn => btn.addEventListener('click', () => setFontDebounced(btn.dataset.font)));
  document.querySelector('#word-wrap')?.addEventListener('change', e => setWordWrapDebounced(e.target.checked));
  const stage = document.querySelector('#reader-stage');
  if (stage) {
    let holdTimer = null, holdPos = null, holdFired = false, downTime = 0;
    const cancelHold = () => { clearTimeout(holdTimer); holdTimer = null; };
    const toggleChrome = () => { chromeVisible = !chromeVisible; document.querySelector('.reader')?.classList.toggle('chrome-visible', chromeVisible); };
    stage.addEventListener('pointerdown', e => { holdFired = false; holdPos = { x: e.clientX, y: e.clientY }; downTime = Date.now(); cancelHold(); holdTimer = setTimeout(() => { holdFired = true; toggleChrome(); }, 500); });
    stage.addEventListener('pointermove', e => { if (holdPos && (Math.abs(e.clientX - holdPos.x) > 12 || Math.abs(e.clientY - holdPos.y) > 12)) cancelHold(); });
    stage.addEventListener('pointerup', e => {
      const quick = Date.now() - downTime < 500;
      const moved = !holdPos || Math.abs(e.clientX - holdPos.x) > 12 || Math.abs(e.clientY - holdPos.y) > 12;
      const fired = holdFired;
      cancelHold(); holdPos = null;
      const img = e.target.closest('img');
      if (img) {
        if (!fired && quick && !moved) openImageViewer(img.getAttribute('src') || '');
        return;
      }
      const noteLink = e.target.closest('.note-link');
      if (noteLink) {
        if (!fired && quick && !moved) openNotePopup(noteLink.getAttribute('data-note') || '');
        return;
      }
      if (fired || !quick || moved) return;
      if (chromeVisible) { chromeVisible = false; document.querySelector('.reader')?.classList.remove('chrome-visible'); }
      const rect = stage.getBoundingClientRect();
      const x = (e.clientX - rect.left) / rect.width;
      if (x < 0.25) changePage(-1); else if (x > 0.75) changePage(1);
    });
    stage.addEventListener('pointercancel', () => { cancelHold(); holdPos = null; });
    stage.addEventListener('contextmenu', e => e.preventDefault());
    stage.addEventListener('touchstart', onTouchStart, { passive: true });
    stage.addEventListener('touchmove', onTouchMove, { passive: true });
    stage.addEventListener('touchend', onTouchEnd, { passive: true });
  }
}
const BRIGHT_MAX = 0.85;
let brightGesture = null, brightDirty = false;
function brightnessLabel(value) { return `☀ ${Math.round((1 - value) * 100)}%`; }
function paintBrightness(value) {
  const overlay = document.querySelector('.brightness-overlay'); if (overlay) overlay.style.opacity = value;
  const indicator = document.querySelector('#brightness-indicator'); if (indicator) { indicator.textContent = brightnessLabel(value); indicator.classList.add('show'); }
}
function onTouchStart(e) { const t = e.changedTouches[0]; swipeStart = { x: t.clientX, y: t.clientY }; brightGesture = { y: t.clientY, value: state.settings.brightness }; brightDirty = false; }
function onTouchMove(e) {
  if (!brightGesture || !swipeStart) return;
  const t = e.changedTouches[0];
  const dx = t.clientX - swipeStart.x, dy = t.clientY - swipeStart.y;
  if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) {
    const h = window.innerHeight || 760;
    const next = Math.max(0, Math.min(BRIGHT_MAX, brightGesture.value + (dy / h) * BRIGHT_MAX));
    state.settings.brightness = Number(next.toFixed(3));
    brightDirty = true;
    paintBrightness(state.settings.brightness);
  }
}
function onTouchEnd(e) {
  if (!swipeStart) { brightGesture = null; return; }
  const t = e.changedTouches[0]; const dx = t.clientX - swipeStart.x; const dy = t.clientY - swipeStart.y; swipeStart = null; brightGesture = null;
  if (Math.abs(dx) > 65 && Math.abs(dx) > Math.abs(dy)) { changePage(dx < 0 ? 1 : -1); return; }
  if (brightDirty) { brightDirty = false; saveState(); }
  const indicator = document.querySelector('#brightness-indicator');
  if (indicator?.classList.contains('show')) setTimeout(() => indicator.classList.remove('show'), 350);
}
function formatPage(text, isFirstPage) {
  return text.split(/\n{2,}/).map((part, index) => { const clean = part.replace(/\s+$/, ''); return (isFirstPage && index === 0 ? `<h3>${escapeHTML(clean)}</h3>` : `<p>${escapeHTML(clean)}</p>`); }).join('');
}
function paginateText(text) {
  const maxChars = Math.max(650, Math.min(1250, Math.floor((window.innerHeight || 760) * 1.35)));
  const tokens = tokenizeText(text); const pages = []; let page = '';
  tokens.forEach(token => { const next = appendToken(page, token); if (page && next.length > maxChars) { pages.push(page); page = token.trim(); } else page = next; });
  if (page) pages.push(page); return pages.length ? pages : [''];
}
function tokenizeText(text) { return text.replace(/\r/g, '').match(/\n{2,}|[^\s]+/g) || []; }
function appendToken(page, token) { return token.startsWith('\n') ? `${page}${page ? '\n\n' : ''}` : (page ? `${page.endsWith('\n\n') ? page : `${page} `}${token}` : token); }
function htmlToText(html) { const tmp = document.createElement('div'); tmp.innerHTML = html || ''; return tmp.textContent || ''; }
function fallbackPages(book) {
  const fallback = book.text || 'У этой книги пока не удалось извлечь текст. Попробуйте открыть её ещё раз или использовать другой файл.';
  const pages = paginateText(fallback);
  if (book.html) return pages.map(part => formatPage(part, false));
  return pages;
}
function splitBlocks(html) {
  const tmp = document.createElement('div'); tmp.innerHTML = html || '';
  return [...tmp.children].map(el => el.outerHTML).filter(Boolean);
}
function explodeBlock(blockHtml) {
  const tmp = document.createElement('div'); tmp.innerHTML = blockHtml; const el = tmp.firstElementChild;
  if (!el) return [];
  const tag = el.tagName.toLowerCase();
  if (tag === 'ul' || tag === 'ol') {
    const items = [...el.children];
    return items.length ? items.map(li => ({ atomic: `<${tag}><li>${li.innerHTML}</li></${tag}>` })) : [{ atomic: blockHtml }];
  }
  if (el.querySelector('img')) return [{ atomic: blockHtml }];
  if (!['p', 'h1', 'h2', 'h3', 'h4', 'blockquote'].includes(tag)) return [{ atomic: blockHtml }];
  const cleaned = el.cloneNode(true);
  for (let node = cleaned.lastChild; node; node = cleaned.lastChild) {
    if (node.nodeType !== 3) break;
    node.textContent = node.textContent.replace(/\s+$/, '');
    if (node.textContent) break;
    cleaned.removeChild(node);
  }
  const words = (cleaned.textContent || '').match(/[^\s]+/g) || [];
  if (!words.length) return [];
  return [{ tag, words, html: cleaned.outerHTML }];
}
function wrapWords(tag, words) { return `<${tag}>${escapeHTML(words.join(' '))}</${tag}>`; }
function paginationKey() {
  const book = activeBook();
  const copy = document.querySelector('#reader-copy');
  const stage = document.querySelector('#reader-stage');
  if (!book || !copy || !stage) return null;
  const style = getComputedStyle(copy);
  const availableHeight = Math.max(80, stage.clientHeight - parseFloat(getComputedStyle(stage).paddingTop) - parseFloat(getComputedStyle(stage).paddingBottom));
  return [book.id, book.html ? book.html.length : (book.text || '').length, style.width, style.fontFamily, style.fontSize, style.fontWeight, style.lineHeight, state.settings.wordWrap, availableHeight].join('|');
}
function layoutSignature() {
  return [window.innerWidth, window.innerHeight, state.settings.fontSize, state.settings.lineHeight, state.settings.font, state.settings.wordWrap].join('|');
}
function currentPagination(book) {
  const cache = paginationCaches.get(book.id);
  return cache && cache.env === layoutSignature() ? cache : null;
}
function ensurePagination() {
  if (view !== 'reader') return;
  const book = activeBook();
  if (!book || !loadedContent.has(book.id)) return;
  const key = paginationKey();
  if (!key) return;
  const cache = paginationCaches.get(book.id);
  if (cache?.key === key) return;
  if (paginationRun) {
    if (paginationRun.key === key) return;
    paginationRun.cancelled = true;
  }
  startPaginationRun(key);
}
function startPaginationRun(key) {
  const book = activeBook();
  const copy = document.querySelector('#reader-copy');
  const stage = document.querySelector('#reader-stage');
  const style = getComputedStyle(copy);
  const availableHeight = Math.max(80, stage.clientHeight - parseFloat(getComputedStyle(stage).paddingTop) - parseFloat(getComputedStyle(stage).paddingBottom));
  const measure = copy.cloneNode(false);
  measure.id = 'reader-measure';
  measure.style.position = 'fixed'; measure.style.left = '-100000px'; measure.style.top = '0'; measure.style.height = 'auto'; measure.style.maxHeight = 'none'; measure.style.width = `${copy.clientWidth}px`; measure.style.overflow = 'visible'; measure.style.visibility = 'hidden'; measure.style.padding = '0'; measure.style.fontSize = style.fontSize; measure.style.fontFamily = style.fontFamily; measure.style.fontWeight = style.fontWeight; measure.style.lineHeight = style.lineHeight; measure.style.letterSpacing = style.letterSpacing;
  (copy.parentNode || document.body).appendChild(measure);
  const run = {
    key, book, measure, availableHeight, cancelled: false,
    pages: [], current: [],
    blocks: book.html ? splitBlocks(book.html) : null,
    blockIndex: 0, parts: [], partIndex: 0,
    stack: [],
    tokens: book.html ? null : tokenizeText(book.text || 'У этой книги пока не удалось извлечь текст. Попробуйте открыть её ещё раз или использовать другой файл.'),
    tokenIndex: 0, page: '', tocPages: {}
  };
  const fits = parts => { measure.innerHTML = parts.join(''); return measure.scrollHeight <= availableHeight; };
  const isMarker = part => /^<span class="toc-marker"/.test(part);
  const flush = (final = false) => {
    if (!run.current.length) return;
    const carry = [];
    if (!final) while (run.current.length && isMarker(run.current[run.current.length - 1])) carry.unshift(run.current.pop());
    const html = run.current.join('');
    if (html) {
      const pageIndex = run.pages.length;
      for (const match of html.matchAll(/data-toc="([^"]+)"/g)) run.tocPages[match[1]] = pageIndex;
      run.pages.push(html);
    }
    run.current = carry;
  };
  const stepHtml = () => {
    if (run.stack.length) {
      const task = run.stack.pop();
      if (!task.words.length) return true;
      const whole = task.originalHtml || wrapWords(task.tag, task.words);
      if (run.current.length) {
        if (fits(run.current.concat([whole]))) { run.current.push(whole); return true; }
        const trial = n => run.current.concat([wrapWords(task.tag, task.words.slice(0, n))]);
        let lo = 0, hi = task.words.length;
        while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); if (fits(trial(mid))) lo = mid; else hi = mid - 1; }
        if (lo > 0) run.current.push(wrapWords(task.tag, task.words.slice(0, lo)));
        flush();
        run.stack.push({ tag: task.tag, words: task.words.slice(lo), originalHtml: null });
        return true;
      }
      if (fits([whole])) { run.current.push(whole); return true; }
      if (task.words.length === 1) { run.current.push(whole); return true; }
      const half = Math.ceil(task.words.length / 2);
      run.stack.push({ tag: task.tag, words: task.words.slice(half), originalHtml: null });
      run.stack.push({ tag: task.tag, words: task.words.slice(0, half), originalHtml: null });
      return true;
    }
    if (run.partIndex < run.parts.length) {
      const part = run.parts[run.partIndex++];
      if (part.words) { run.stack.push({ tag: part.tag, words: part.words, originalHtml: part.html }); return true; }
      if (run.current.length && !fits(run.current.concat([part.atomic]))) flush();
      run.current.push(part.atomic);
      return true;
    }
    if (run.blockIndex < run.blocks.length) {
      run.parts = explodeBlock(run.blocks[run.blockIndex++]);
      run.partIndex = 0;
      return true;
    }
    flush(true);
    return false;
  };
  const stepTxt = () => {
    if (run.tokenIndex < run.tokens.length) {
      const token = run.tokens[run.tokenIndex++];
      const next = appendToken(run.page, token);
      measure.innerHTML = formatPage(next, run.pages.length === 0);
      if (run.page && measure.scrollHeight > availableHeight) { run.pages.push(run.page); run.page = token.trim(); }
      else run.page = next;
      return true;
    }
    if (run.page) run.pages.push(run.page);
    return false;
  };
  const finish = () => {
    measure.remove();
    if (paginationKey() !== key) { paginationRun = null; ensurePagination(); return; }
    const pages = run.pages.length ? run.pages : [book.html ? '' : ''];
    paginationCaches.set(book.id, { id: book.id, key, pages, env: layoutSignature(), tocPages: run.tocPages });
    while (paginationCaches.size > 8) {
      const oldest = paginationCaches.keys().next().value;
      if (oldest === book.id) break;
      paginationCaches.delete(oldest);
    }
    if (positionedId !== book.id) { positionedId = book.id; if (book.pageIndex != null) readerPageIndex = Math.min(Math.max(book.pageIndex, 0), pages.length - 1); else if (book.progress) readerPageIndex = pageIndexForProgress(pages.map(part => book.html ? htmlToText(part).length : part.length), book.progress); }
    readerPageIndex = Math.min(readerPageIndex, pages.length - 1);
    paginationRun = null;
    render();
  };
  const step = () => {
    if (run.cancelled) { measure.remove(); if (paginationRun === run) paginationRun = null; return; }
    if (paginationKey() !== key) { measure.remove(); if (paginationRun === run) paginationRun = null; ensurePagination(); return; }
    if (!measure.isConnected) { const stageNow = document.querySelector('#reader-stage'); (stageNow || document.body).appendChild(measure); }
    const started = performance.now();
    let more = true;
    do { more = book.html ? stepHtml() : stepTxt(); } while (more && performance.now() - started < 8);
    if (!more) { finish(); return; }
    setTimeout(step, 0);
  };
  const beginStepping = () => {
    if (run.cancelled) { measure.remove(); if (paginationRun === run) paginationRun = null; return; }
    setTimeout(step, 0);
  };
  paginationRun = run;
  if (book.html) {
    const srcs = [...new Set([...book.html.matchAll(/<img\b[^>]*\bsrc="([^"]+)"/gi)].map(m => m[1]))].slice(0, 100);
    if (srcs.length) {
      const preload = srcs.map(src => { const im = new Image(); im.decoding = 'async'; try { im.src = src; } catch (_) {} return im; });
      Promise.allSettled(preload.map(im => Promise.race([Promise.resolve().then(() => im.decode()).catch(() => 0), new Promise(resolve => setTimeout(resolve, 1500))])))
        .then(() => {
          if (run.cancelled || paginationKey() !== key) { measure.remove(); if (paginationRun === run) paginationRun = null; ensurePagination(); return; }
          beginStepping();
        });
      return;
    }
  }
  beginStepping();
}
function changePage(delta) {
  const book = activeBook(); if (!book) return; const pages = currentPagination(book)?.pages || fallbackPages(book); const next = Math.max(0, Math.min(pages.length - 1, readerPageIndex + delta));
  if (next === readerPageIndex) { showToast(delta > 0 ? 'Это последняя страница' : 'Это первая страница'); return; }
  readerPageIndex = next; book.pageIndex = next; book.progress = pages.length <= 1 ? 100 : Math.round((next / (pages.length - 1)) * 100); book.updated = Date.now(); saveState(book); render();
}
function pageIndexForProgress(plainLengths, progress) {
  const total = plainLengths.reduce((sum, len) => sum + len, 0);
  const target = Math.max(0, Math.floor((total || 1) * progress / 100)); let offset = 0;
  for (let index = 0; index < plainLengths.length; index++) { offset += plainLengths[index]; if (target <= offset) return index; }
  return plainLengths.length - 1;
}

fileInput.addEventListener('change', async event => {
  const files = [...event.target.files];
  for (const file of files) {
    try {
      const book = await importBook(file);
      state.books.push(book);
      loadedContent.add(book.id);
      if (db) {
        try { await persistBook(book); }
        catch (error) { console.warn('chitalca: не удалось сохранить книгу', error); showToast('Книга добавлена, но не сохранилась на устройстве'); }
      }
      saveState();
    } catch (error) { showToast(error.message || 'Не удалось открыть файл'); }
  }
  fileInput.value = '';
  render();
  if (files.length) showToast(`${files.length} ${plural(files.length, 'книга добавлена', 'книги добавлены', 'книг добавлено')}`);
});
const RU_LETTER_FREQ = { 'о': 10.97, 'е': 8.45, 'а': 8.01, 'и': 7.35, 'н': 6.7, 'т': 6.26, 'с': 5.47, 'р': 4.73, 'в': 4.54, 'л': 4.4, 'к': 3.49, 'м': 3.21, 'д': 2.98, 'п': 2.81, 'у': 2.62, 'я': 2.01, 'ы': 1.9, 'ь': 1.74, 'г': 1.7, 'з': 1.65, 'б': 1.59, 'ч': 1.44, 'й': 1.21, 'х': 0.97, 'ж': 0.94, 'ш': 0.73, 'ю': 0.64, 'ц': 0.48, 'щ': 0.36, 'э': 0.32, 'ф': 0.26, 'ъ': 0.04, 'ё': 0.04 };
function cyrillicScore(text) {
  let letters = 0, weighted = 0, upper = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    const lower = char.toLowerCase();
    const frequency = RU_LETTER_FREQ[lower];
    if (frequency === undefined) continue;
    letters++;
    weighted += frequency;
    if (char !== lower) upper++;
  }
  if (letters < 4) return -1;
  return weighted / letters - (upper / letters) * 12;
}
function detectUtf16(bytes) {
  const sample = bytes.subarray(0, Math.min(bytes.length, 4096));
  let evenZero = 0, oddZero = 0;
  for (let i = 0; i < sample.length; i++) if (sample[i] === 0) { if (i % 2 === 0) evenZero++; else oddZero++; }
  if (oddZero > sample.length * 0.2 && evenZero < sample.length * 0.05) return 'utf-16le';
  if (evenZero > sample.length * 0.2 && oddZero < sample.length * 0.05) return 'utf-16be';
  return null;
}
function decodeBytesSmart(bytes) {
  if (!bytes || !bytes.length) return '';
  if (bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) return new TextDecoder('utf-8').decode(bytes.subarray(3));
  if (bytes.length >= 2 && bytes[0] === 0xFF && bytes[1] === 0xFE) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes.length >= 2 && bytes[0] === 0xFE && bytes[1] === 0xFF) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  const utf16 = detectUtf16(bytes);
  if (utf16) { try { return new TextDecoder(utf16).decode(bytes); } catch (_) {} }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch (_) {
    let cp1251 = '';
    try { cp1251 = new TextDecoder('windows-1251').decode(bytes); } catch (_) {}
    let koi8 = '';
    try { koi8 = new TextDecoder('koi8-r').decode(bytes); } catch (_) {}
    if (koi8 && cyrillicScore(koi8) > cyrillicScore(cp1251)) return koi8;
    return cp1251;
  }
}
async function fileTextSmart(file) { return decodeBytesSmart(new Uint8Array(await file.arrayBuffer())); }
async function importBook(file) {
  const extension = file.name.split('.').pop().toLowerCase();
  if (!['fb2', 'epub', 'txt', 'docx'].includes(extension)) {
    throw new Error(extension === 'doc' ? 'Старый формат DOC не поддерживается — сохраните файл как DOCX' : 'Файл не поддерживается');
  }
  let title = file.name.replace(/\.[^.]+$/, ''), author = 'Импортированный файл', text = '', html = '', notes = null, coverData = null, toc = null;
  if (extension === 'txt') text = await fileTextSmart(file);
  else if (extension === 'fb2') {
    const raw = await fileTextSmart(file); const xml = new DOMParser().parseFromString(raw, 'application/xml');
    title = xml.querySelector('book-title')?.textContent || title;
    author = [xml.querySelector('first-name')?.textContent, xml.querySelector('last-name')?.textContent].filter(Boolean).join(' ') || author;
    const binaries = {};
    [...xml.getElementsByTagName('binary')].forEach(bin => { const id = bin.getAttribute('id'); if (id) binaries[id] = { type: bin.getAttribute('content-type') || 'image/jpeg', data: bin.textContent.replace(/\s/g, '') }; });
    try {
      const coverImage = xml.querySelector('description > title-info > coverpage > image');
      if (coverImage) {
        const href = coverImage.getAttribute('xlink:href') || coverImage.getAttribute('l:href') || coverImage.getAttribute('href') || '';
        const bin = binaries[href.replace(/^#/, '')];
        if (bin) coverData = await resolveCover(`data:${bin.type};base64,${bin.data}`);
      }
    } catch (_) {}
    const bodies = [...xml.getElementsByTagName('body')].filter(body => !['notes', 'note'].includes(body.getAttribute('name')));
    const tocEntries = [];
    html = bodies.map(body => fb2BodyToHtml(body, binaries, tocEntries)).join('');
    if (tocEntries.length) toc = tocEntries;
    text = htmlToText(html);
    const noteBodies = [...xml.getElementsByTagName('body')].filter(body => ['notes', 'note'].includes(body.getAttribute('name')));
    if (noteBodies.length) {
      const noteIdFor = el => {
        if (el.nodeType !== 1) return '';
        const own = el.getAttribute('id') || el.getAttribute('name') || '';
        if (own) return own;
        const anchors = el.getElementsByTagName('a');
        for (const anchor of anchors) { const value = anchor.getAttribute('id') || anchor.getAttribute('name'); if (value) return value; }
        return '';
      };
      const collected = {};
      let order = 0;
      noteBodies.forEach(body => {
        const sections = [...body.childNodes].filter(node => node.nodeType === 1);
        (sections.length ? sections : [body]).forEach(section => {
          order += 1;
          const id = noteIdFor(section) || `n${order}`;
          const blockHtml = fb2BodyToHtml(section, binaries);
          if (htmlToText(blockHtml).trim()) collected[id] = blockHtml;
        });
      });
      if (Object.keys(collected).length) notes = collected;
    }
  }
  else {
    const entries = await unzip(file);
    if (extension === 'docx') {
      const doc = entries.text['word/document.xml'] || ''; const xml = new DOMParser().parseFromString(doc, 'application/xml');
      const relsDoc = entries.text['word/_rels/document.xml.rels'] || ''; const relsXml = new DOMParser().parseFromString(relsDoc, 'application/xml');
      const coreDoc = entries.text['docProps/core.xml'] || '';
      if (coreDoc) {
        const coreXml = new DOMParser().parseFromString(coreDoc, 'application/xml');
        title = coreXml.querySelector('title, dc\\:title')?.textContent || title;
        author = coreXml.querySelector('creator, dc\\:creator')?.textContent || author;
      }
      const docx = docxToHtml(xml, relsXml, entries.img);
      html = docx.html;
      if (docx.toc.length) toc = docx.toc;
      text = htmlToText(html);
    } else {
      const container = entries.text['META-INF/container.xml'] || ''; const cxml = new DOMParser().parseFromString(container, 'application/xml');
      const root = cxml.querySelector('rootfile')?.getAttribute('full-path') || 'OEBPS/content.opf';
      const opf = entries.text[root] || ''; const opfXml = new DOMParser().parseFromString(opf, 'application/xml');
      title = opfXml.querySelector('dc\\:title, title')?.textContent || title; author = opfXml.querySelector('dc\\:creator, creator')?.textContent || author;
      const base = root.includes('/') ? root.slice(0, root.lastIndexOf('/') + 1) : '';
      const manifestItems = [...opfXml.querySelectorAll('manifest item')].map(item => ({ id: item.getAttribute('id'), href: item.getAttribute('href') || '', type: item.getAttribute('media-type') || '', properties: item.getAttribute('properties') || '' }));
      const manifest = Object.fromEntries(manifestItems.map(item => [item.id, item.href]));
      const coverMeta = [...opfXml.querySelectorAll('metadata meta')].find(meta => (meta.getAttribute('name') || '').toLowerCase() === 'cover');
      const coverItem = manifestItems.find(item => /(^|\s)cover-image(\s|$)/.test(item.properties)) || manifestItems.find(item => item.id === coverMeta?.getAttribute('content')) || manifestItems.find(item => /cover/i.test(item.id) && item.type.startsWith('image/'));
      if (coverItem) {
        const coverHref = decodeURLPath(coverItem.href.replace(/^\.?\//, ''));
        const coverKey = normalizeZipPath(base + coverHref);
        const coverUrl = entries.img[coverKey] || entries.img[coverHref] || entries.img[coverItem.href];
        if (coverUrl) { try { coverData = await resolveCover(coverUrl); } catch (_) {} }
      }
      const tocEntries = buildEpubToc(opfXml, manifestItems, base, entries);
      const tocByFile = new Map();
      tocEntries.forEach(entry => {
        if (!tocByFile.has(entry.file)) tocByFile.set(entry.file, []);
        tocByFile.get(entry.file).push(entry);
      });
      const ids = [...opfXml.querySelectorAll('spine itemref')].map(i => i.getAttribute('idref'));
      html = ids.map(id => {
        const href = decodeURLPath((manifest[id] || '').replace(/^\.?\//, ''));
        const docPath = normalizeZipPath(base + href);
        const docBase = normalizeZipPath(base + href.replace(/[^/]+$/, ''));
        const source = entries.text[base + href] || entries.text[href] || '';
        if (!source) return '';
        const doc = new DOMParser().parseFromString(source, 'text/html');
        const docToc = tocByFile.get(docPath) || [];
        const startAnchors = [];
        docToc.forEach(entry => {
          if (!entry.fragment) { startAnchors.push(entry.anchor); return; }
          const target = doc.getElementById(entry.fragment) || [...doc.querySelectorAll('[name]')].find(el => el.getAttribute('name') === entry.fragment);
          const block = target?.closest?.('p,h1,h2,h3,h4,h5,h6,blockquote,pre,li') || target?.querySelector?.('p,h1,h2,h3,h4,h5,h6,blockquote,pre,li');
          if (block) {
            const previous = block.getAttribute('data-toc-anchor');
            block.setAttribute('data-toc-anchor', previous ? `${previous}|${entry.anchor}` : entry.anchor);
          } else {
            startAnchors.push(entry.anchor);
          }
        });
        return collectBlocks(doc.body || doc, src => resolveEpubImage(src, docBase, entries.img), startAnchors);
      }).join('');
      if (tocEntries.length) toc = tocEntries.map(({ title, level, anchor }) => ({ title, level, anchor }));
      text = htmlToText(html);
    }
  }
  if (html && !toc?.length) {
    const fallbackToc = buildTocFromHtml(html);
    if (fallbackToc.toc.length) { html = fallbackToc.html; toc = fallbackToc.toc; }
  }
  if (!text.trim()) text = `Файл «${title}» добавлен.\n\nТекст не удалось извлечь автоматически в этом браузере, но книга сохранена в библиотеке.`;
  const book = { id: `book-${Date.now()}-${Math.random().toString(16).slice(2)}`, title, author, format: extension.toUpperCase(), progress: 0, text: text.trim(), cover: null, updated: Date.now() };
  if (html && htmlToText(html).trim()) book.html = html;
  if (toc?.length) book.toc = toc;
  if (notes) book.notes = notes;
  if (coverData) book.coverData = coverData;
  return book;
}
async function resolveCover(url) {
  if (url.startsWith('data:image/svg')) return url; // SVG без intrinsic size — оригинал как есть
  try { atob(url.slice(url.indexOf(';base64,') + 8)); }
  catch (_) { return null; } // битый base64 — обложки нет и без ошибки в консоли
  try { return await downscaleCover(url); }
  catch (_) { return url; } // canvas недоступен — оригинал
}
function downscaleCover(url) {
  return new Promise(resolve => {
    const img = new Image();
    img.onload = () => {
      try {
        const w = img.naturalWidth, h = img.naturalHeight;
        if (!w || !h) { resolve(null); return; }
        const max = Math.max(w, h);
        if (max <= 512) { resolve(url); return; }
        const scale = 512 / max;
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(w * scale));
        canvas.height = Math.max(1, Math.round(h * scale));
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        const jpeg = canvas.toDataURL('image/jpeg', 0.85);
        resolve(jpeg && jpeg.startsWith('data:') ? jpeg : url);
      } catch (_) { resolve(url); }
    };
    img.onerror = () => resolve(null); // битый binary — обложки нет
    img.src = url;
  });
}
function normalizeZipPath(path) {
  const parts = [];
  path.split('/').forEach(part => { if (!part || part === '.') return; if (part === '..') parts.pop(); else parts.push(part); });
  return parts.join('/');
}
function decodeURLPath(path) { try { return decodeURIComponent(path); } catch (_) { return path; } }
function resolveEpubImage(src, docBase, images) {
  if (!src) return '';
  if (src.startsWith('data:')) return src;
  const clean = decodeURLPath(src.split('#')[0].split('?')[0]);
  const key = normalizeZipPath(docBase.replace(/\/?$/, '/') + clean.replace(/^\.?\//, ''));
  return images[key] || images[clean] || '';
}
function parseEpubNav(navDoc, navBase) {
  const navs = [...navDoc.querySelectorAll('nav')];
  const tocNav = navs.find(nav => {
    const type = nav.getAttribute('epub:type') || nav.getAttribute('role') || nav.getAttributeNS?.('http://www.idpf.org/2007/ops', 'type') || '';
    return type.split(/\s+/).includes('toc') || type === 'doc-toc';
  }) || navs.find(nav => nav.querySelector('a[href]')) || navs[0];
  const root = tocNav || navDoc.body || navDoc;
  const out = [];
  const walk = (ol, level) => {
    [...ol.children].forEach(li => {
      if (!li.tagName || li.tagName.toLowerCase() !== 'li') return;
      const direct = [...li.children].find(child => ['a', 'span'].includes(child.tagName.toLowerCase()));
      if (direct) {
        const title = direct.textContent.trim().replace(/\s+/g, ' ');
        const href = direct.getAttribute('href') || '';
        if (title && href) out.push({ title, href, level, base: navBase });
      }
      const sub = [...li.children].find(child => child.tagName.toLowerCase() === 'ol');
      if (sub) walk(sub, level + 1);
    });
  };
  const firstList = root.querySelector('ol');
  if (firstList) walk(firstList, 0);
  if (!out.length) {
    root.querySelectorAll('a[href]').forEach(link => {
      const title = link.textContent.trim().replace(/\s+/g, ' ');
      if (title) out.push({ title, href: link.getAttribute('href'), level: 0, base: navBase });
    });
  }
  return out;
}
function parseEpubNcx(ncxDoc, ncxBase) {
  const out = [];
  const points = [...ncxDoc.getElementsByTagName('*')].filter(el => (el.localName || '').toLowerCase() === 'navpoint');
  points.forEach(point => {
    const direct = name => [...point.children].find(el => (el.localName || '').toLowerCase() === name);
    const label = direct('navlabel');
    const text = label ? [...label.getElementsByTagName('*')].find(el => (el.localName || '').toLowerCase() === 'text') : null;
    const content = direct('content');
    const title = text?.textContent.trim().replace(/\s+/g, ' ') || '';
    const src = content?.getAttribute('src') || '';
    let level = 0;
    for (let parent = point.parentNode; parent && parent.nodeType === 1; parent = parent.parentNode) {
      if ((parent.localName || '').toLowerCase() === 'navpoint') level++;
    }
    if (title && src) out.push({ title, href: src, level, base: ncxBase });
  });
  return out;
}
function buildEpubToc(opfXml, manifestItems, base, entries) {
  const spine = opfXml.querySelector('spine');
  const spineToc = spine?.getAttribute('toc') || '';
  const navItem = manifestItems.find(item => /(^|\s)nav(\s|$)/.test(item.properties));
  const ncxItem = manifestItems.find(item => item.id === spineToc) || manifestItems.find(item => item.type === 'application/x-dtbncx+xml');
  let raw = [];
  if (navItem) {
    const navHref = decodeURLPath(navItem.href.replace(/^\.?\//, ''));
    const navPath = normalizeZipPath(base + navHref);
    const source = entries.text[navPath] || entries.text[base + navItem.href] || '';
    if (source) {
      const navDoc = new DOMParser().parseFromString(source, 'text/html');
      raw = parseEpubNav(navDoc, navPath.slice(0, navPath.lastIndexOf('/') + 1));
    }
  }
  if (!raw.length && ncxItem) {
    const ncxHref = decodeURLPath(ncxItem.href.replace(/^\.?\//, ''));
    const ncxPath = normalizeZipPath(base + ncxHref);
    const source = entries.text[ncxPath] || entries.text[base + ncxItem.href] || '';
    if (source) {
      const ncxDoc = new DOMParser().parseFromString(source, 'application/xml');
      raw = parseEpubNcx(ncxDoc, ncxPath.slice(0, ncxPath.lastIndexOf('/') + 1));
    }
  }
  const toc = [];
  raw.forEach(item => {
    const href = decodeURLPath(item.href || '');
    if (!href || /^[a-z]+:/i.test(href)) return;
    const [filePart, fragment = ''] = href.split('#');
    if (!filePart) return;
    const title = item.title.trim();
    if (!title) return;
    const file = normalizeZipPath(filePart.startsWith('/') ? filePart : item.base + filePart);
    toc.push({ title, level: Math.max(0, Number(item.level) || 0), anchor: `toc-${toc.length}`, file, fragment: decodeURLPath(fragment) });
  });
  return toc;
}
function fb2BodyToHtml(body, binaries, toc = null) {
  const localTag = node => (node.tagName || '').toLowerCase().replace(/^.*:/, '');
  const titleText = node => [...node.childNodes].filter(child => child.nodeType === 1 && localTag(child) === 'p').map(child => child.textContent.trim()).filter(Boolean).join(' ') || node.textContent.trim();
  const marker = anchor => `<span class="toc-marker" data-toc="${anchor}"></span>`;
  const addEntry = (title, level) => {
    if (!toc || !title) return '';
    const anchor = `toc-${toc.length}`;
    toc.push({ title, anchor, level });
    return marker(anchor);
  };
  const kids = (node, level) => [...node.childNodes].map(child => walk(child, level)).join('');
  const imgFor = node => {
    const href = node.getAttribute('xlink:href') || node.getAttribute('l:href') || node.getAttribute('href') || '';
    const bin = binaries[href.replace(/^#/, '')];
    return bin ? `<img src="data:${bin.type};base64,${bin.data}" alt="">` : '';
  };
  function walk(node, level = 0) {
    if (node.nodeType === 3) return escapeHTML(node.textContent);
    if (node.nodeType !== 1) return '';
    const tag = localTag(node);
    if (tag === 'section') {
      const titleNode = [...node.childNodes].find(child => child.nodeType === 1 && localTag(child) === 'title');
      const prefix = titleNode ? addEntry(titleText(titleNode), level) : '';
      return prefix + kids(node, level + 1);
    }
    if (tag === 'p' || tag === 'subtitle' || tag === 'text-author') return `<p>${kids(node, level)}</p>`;
    if (tag === 'title') { const t = titleText(node); return t ? `<h3>${escapeHTML(t)}</h3>` : ''; }
    if (tag === 'emphasis') return `<em>${kids(node, level)}</em>`;
    if (tag === 'strong') return `<strong>${kids(node, level)}</strong>`;
    if (tag === 'strikethrough') return `<s>${kids(node, level)}</s>`;
    if (tag === 'sub') return `<sub>${kids(node, level)}</sub>`;
    if (tag === 'sup') return `<sup>${kids(node, level)}</sup>`;
    if (tag === 'v') return `${kids(node, level)}<br>`;
    if (tag === 'empty-line') return '<p><br></p>';
    if (tag === 'image') return imgFor(node);
    if (tag === 'a') {
      const href = node.getAttribute('xlink:href') || node.getAttribute('l:href') || node.getAttribute('href') || '';
      if (href.startsWith('#')) return `<button type="button" class="note-link" data-note="${escapeHTML(href.slice(1))}">${kids(node, level)}</button>`;
      return kids(node, level);
    }
    return kids(node, level);
  }
  const topTitle = [...body.childNodes].find(child => child.nodeType === 1 && localTag(child) === 'title');
  const prefix = topTitle ? addEntry(titleText(topTitle), 0) : '';
  return prefix + [...body.childNodes].map(node => {
    if (node.nodeType === 3) return node.textContent.trim() ? `<p>${escapeHTML(node.textContent)}</p>` : '';
    return walk(node, topTitle ? 1 : 0);
  }).join('');
}
function collectBlocks(root, resolveImg, startAnchors = []) {
  const doc = document.implementation.createHTMLDocument('');
  const blocks = [];
  const usedAnchors = new Set();
  const addMarker = anchor => {
    if (!anchor || usedAnchors.has(anchor)) return;
    usedAnchors.add(anchor);
    const marker = doc.createElement('span');
    marker.className = 'toc-marker';
    marker.setAttribute('data-toc', anchor);
    blocks.push(marker);
  };
  const markerAttr = node => {
    const attr = node.getAttribute && node.getAttribute('data-toc-anchor');
    if (attr) attr.split('|').forEach(addMarker);
  };
  startAnchors.forEach(addMarker);
  const inlineNode = node => {
    if (node.nodeType === 3) return node.textContent ? doc.createTextNode(node.textContent) : null;
    if (node.nodeType !== 1) return null;
    const tag = node.tagName.toLowerCase();
    if (['script', 'style', 'link', 'meta', 'head', 'title'].includes(tag)) return null;
    if (tag === 'br') return doc.createElement('br');
    if (tag === 'img') {
      const src = resolveImg(node.getAttribute('src') || '');
      if (!src) return null;
      const img = doc.createElement('img'); img.setAttribute('src', src); img.setAttribute('alt', node.getAttribute('alt') || '');
      return img;
    }
    if (tag === 'button' && node.classList.contains('note-link') && node.getAttribute('data-note')) {
      const btn = doc.createElement('button');
      btn.setAttribute('type', 'button');
      btn.setAttribute('class', 'note-link');
      btn.setAttribute('data-note', node.getAttribute('data-note'));
      appendInline(node, btn);
      return btn;
    }
    const inlineTags = { strong: 'strong', b: 'strong', em: 'em', i: 'em', u: 'u', s: 's', strike: 's', sub: 'sub', sup: 'sup', span: 'span', font: 'span', a: 'span', code: 'code' };
    if (inlineTags[tag]) { const el = doc.createElement(inlineTags[tag]); appendInline(node, el); return el; }
    const frag = doc.createDocumentFragment(); appendInline(node, frag); return frag;
  };
  const appendInline = (node, parent) => { node.childNodes.forEach(child => { const built = inlineNode(child); if (built) parent.appendChild(built); }); };
  const pushText = text => { if (text && text.trim()) { const p = doc.createElement('p'); p.textContent = text; blocks.push(p); } };
  const block = node => {
    if (node.nodeType === 3) { pushText(node.textContent); return; }
    if (node.nodeType !== 1) return;
    const tag = node.tagName.toLowerCase();
    if (['script', 'style', 'link', 'meta', 'head', 'title'].includes(tag)) return;
    if (['p', 'h1', 'h2', 'h3', 'h4', 'blockquote', 'pre'].includes(tag)) {
      markerAttr(node);
      const el = doc.createElement(tag); appendInline(node, el);
      if (el.textContent.trim() || el.querySelector('img')) blocks.push(el);
      return;
    }
    if (tag === 'hr') { markerAttr(node); blocks.push(doc.createElement('hr')); return; }
    if (tag === 'ul' || tag === 'ol') {
      if (node.querySelectorAll) node.querySelectorAll('[data-toc-anchor]').forEach(markerAttr);
      const list = doc.createElement(tag);
      node.childNodes.forEach(child => {
        if (child.nodeType === 3) { pushText(child.textContent); return; }
        if (child.nodeType === 1 && child.tagName.toLowerCase() === 'li') { const item = doc.createElement('li'); appendInline(child, item); if (item.textContent.trim() || item.querySelector('img')) list.appendChild(item); }
        else block(child);
      });
      if (list.children.length) blocks.push(list);
      return;
    }
    if (tag === 'li') { markerAttr(node); const p = doc.createElement('p'); appendInline(node, p); if (p.textContent.trim() || p.querySelector('img')) blocks.push(p); return; }
    if (tag === 'img') {
      markerAttr(node);
      const built = inlineNode(node);
      if (built) { const wrap = doc.createElement('p'); wrap.appendChild(built); blocks.push(wrap); }
      return;
    }
    node.childNodes.forEach(block);
  };
  block(root);
  const wrap = doc.createElement('div'); blocks.forEach(item => wrap.appendChild(item));
  return wrap.innerHTML;
}
function buildTocFromHtml(html) {
  if (!html) return { html, toc: [] };
  const holder = document.createElement('div');
  holder.innerHTML = html;
  const toc = [];
  holder.querySelectorAll('h1,h2,h3,h4').forEach(heading => {
    const title = heading.textContent.trim().replace(/\s+/g, ' ');
    if (!title) return;
    const anchor = `toc-h${toc.length}`;
    toc.push({ title, level: Math.max(0, Number(heading.tagName[1]) - 1), anchor });
    const marker = document.createElement('span');
    marker.className = 'toc-marker';
    marker.setAttribute('data-toc', anchor);
    let target = heading;
    while (target.parentNode && target.parentNode !== holder) target = target.parentNode;
    target.parentNode.insertBefore(marker, target);
  });
  return { html: holder.innerHTML, toc };
}
function docxToHtml(docXml, relsXml, images) {
  const doc = document.implementation.createHTMLDocument('');
  const rels = {};
  [...relsXml.getElementsByTagName('Relationship')].forEach(rel => { rels[rel.getAttribute('Id')] = rel.getAttribute('Target'); });
  const blocks = [];
  const toc = [];
  const imgSrc = embedId => {
    const target = rels[embedId];
    if (!target) return '';
    const key = normalizeZipPath('word/' + target.replace(/^\.?\//, ''));
    return images[key] || '';
  };
  const runHtml = run => {
    const frag = doc.createDocumentFragment();
    const rPr = run.getElementsByTagName('w:rPr')[0];
    const bold = !!rPr?.getElementsByTagName('w:b').length;
    const italic = !!rPr?.getElementsByTagName('w:i').length;
    [...run.childNodes].forEach(child => {
      if (child.nodeType !== 1) return;
      const tag = (child.tagName || '').toLowerCase();
      if (tag === 'w:t' || tag === 't') {
        let el = doc.createTextNode(child.textContent);
        if (italic) { const em = doc.createElement('em'); em.appendChild(el); el = em; }
        if (bold) { const st = doc.createElement('strong'); st.appendChild(el); el = st; }
        frag.appendChild(el);
      } else if (tag === 'w:br' || tag === 'br') frag.appendChild(doc.createElement('br'));
      else if (tag === 'w:drawing' || tag === 'w:pict') {
        const blip = child.getElementsByTagName('a:blip')[0];
        const src = blip ? imgSrc(blip.getAttribute('r:embed')) : '';
        if (src) { const img = doc.createElement('img'); img.setAttribute('src', src); frag.appendChild(img); }
      }
    });
    const wrap = doc.createElement('span'); wrap.appendChild(frag); return wrap.innerHTML;
  };
  let openList = null;
  const closeList = () => { if (openList) { blocks.push(openList.outerHTML); openList = null; } };
  [...docXml.getElementsByTagName('w:p')].forEach(p => {
    const isList = p.getElementsByTagName('w:numPr').length > 0;
    const styleEl = p.getElementsByTagName('w:pStyle')[0];
    const styleName = (styleEl?.getAttribute('w:val') || '').toLowerCase();
    const inner = [...p.getElementsByTagName('w:r')].map(runHtml).join('');
    if (!htmlToText(inner).trim() && !inner.includes('<img')) { closeList(); return; }
    if (isList) {
      if (!openList) openList = doc.createElement('ul');
      const item = doc.createElement('li'); item.innerHTML = inner; openList.appendChild(item);
      return;
    }
    closeList();
    const isHeading = styleName.startsWith('heading');
    const tag = styleName.startsWith('heading1') ? 'h3' : isHeading ? 'h4' : 'p';
    if (isHeading) {
      const title = htmlToText(inner).trim().replace(/\s+/g, ' ');
      if (title) {
        const anchor = `toc-${toc.length}`;
        toc.push({ title, level: styleName.startsWith('heading1') ? 0 : 1, anchor });
        blocks.push(`<span class="toc-marker" data-toc="${anchor}"></span>`);
      }
    }
    blocks.push(`<${tag}>${inner}</${tag}>`);
  });
  closeList();
  return { html: blocks.join(''), toc };
}
function bytesToBase64(bytes) {
  let out = ''; const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) out += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  return btoa(out);
}
function mimeForImage(name) {
  const ext = name.split('.').pop().toLowerCase();
  return { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml', bmp: 'image/bmp' }[ext] || '';
}
async function unzip(file) {
  const buffer = await file.arrayBuffer(), view = new DataView(buffer), bytes = new Uint8Array(buffer), decoder = new TextDecoder();
  let eocd = -1; for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 66000); i--) if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('Не удалось прочитать архив книги'); const count = view.getUint16(eocd + 10, true), centralOffset = view.getUint32(eocd + 16, true); let pos = centralOffset; const text = {}, img = {};
  for (let i = 0; i < count; i++) { if (view.getUint32(pos, true) !== 0x02014b50) break; const method = view.getUint16(pos + 10, true), compressed = view.getUint32(pos + 20, true), nameLen = view.getUint16(pos + 28, true), extraLen = view.getUint16(pos + 30, true), commentLen = view.getUint16(pos + 32, true), localOffset = view.getUint32(pos + 42, true); const name = decoder.decode(bytes.slice(pos + 46, pos + 46 + nameLen)); pos += 46 + nameLen + extraLen + commentLen; if (name.endsWith('/')) continue; const lp = localOffset + 30, localNameLen = view.getUint16(localOffset + 26, true), localExtraLen = view.getUint16(localOffset + 28, true), data = bytes.slice(lp + localNameLen + localExtraLen, lp + localNameLen + localExtraLen + compressed); let raw = data; if (method === 8) raw = new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer()); const mime = mimeForImage(name); if (mime) img[name] = `data:${mime};base64,${bytesToBase64(raw)}`; else if (!/\.(otf|ttf|woff2?|eot)$/i.test(name)) text[name] = decodeBytesSmart(raw); }
  return { text, img };
}

function updateClock() {
  const el = document.querySelector('#reader-clock');
  if (!el) return;
  const now = new Date();
  el.textContent = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}
function scheduleClock() {
  clearTimeout(clockTimer);
  const now = new Date();
  const delay = 60000 - now.getSeconds() * 1000 - now.getMilliseconds() + 50;
  clockTimer = setTimeout(() => { updateClock(); scheduleClock(); }, delay);
}
function applyBatteryUI() {
  const group = document.querySelector('#reader-battery');
  const text = document.querySelector('#reader-battery-text');
  const fill = document.querySelector('#reader-battery-fill');
  if (!group || !text || !fill) return;
  if (batteryLevel == null) { group.style.visibility = 'hidden'; return; }
  group.style.visibility = '';
  const percent = Math.max(0, Math.min(100, Math.round(batteryLevel * 100)));
  text.textContent = `${percent}%`;
  fill.style.width = `${percent}%`;
  group.classList.toggle('charging', batteryCharging);
}
function initBattery() {
  if (!navigator.getBattery) return;
  navigator.getBattery().then(battery => {
    const apply = () => { batteryLevel = battery.level; batteryCharging = battery.charging; applyBatteryUI(); };
    battery.addEventListener?.('levelchange', apply);
    battery.addEventListener?.('chargingchange', apply);
    apply();
  }).catch(() => {});
}
function cacheStatusBarHeight(statusBar) {
  try {
    statusBar.getInfo?.()?.then?.(info => {
      if (info?.height) document.documentElement.style.setProperty('--statusbar-height', `${info.height}px`);
    })?.catch?.(() => {});
  } catch (_) {}
}
function syncStatusBar() {
  const statusBar = window.Capacitor?.Plugins?.StatusBar;
  if (!statusBar) return;
  const mode = view === 'reader' ? 'hidden' : 'shown';
  if (statusBarMode === mode) return;
  statusBarMode = mode;
  try {
    if (mode === 'hidden') {
      const finishHide = () => {
        if (statusBarMode !== 'hidden' || view !== 'reader') return;
        statusBar.setOverlaysWebView?.({ overlay: true })?.catch?.(() => {});
        statusBar.hide?.()?.catch?.(() => {});
      };
      const info = statusBar.getInfo?.();
      if (info && typeof info.then === 'function') {
        info.then(result => {
          if (result?.height) document.documentElement.style.setProperty('--statusbar-height', `${result.height}px`);
        }).catch(() => {}).then(finishHide);
      } else {
        finishHide();
      }
    } else {
      cacheStatusBarHeight(statusBar);
      statusBar.show?.()?.catch?.(() => {});
    }
  } catch (_) {}
}
function setupStatusBar() {
  if (statusBarBound) { syncStatusBar(); return; }
  const statusBar = window.Capacitor?.Plugins?.StatusBar;
  if (!statusBar) {
    if (statusBarAttempts++ < 20) setTimeout(setupStatusBar, 250);
    return;
  }
  statusBarBound = true;
  try { statusBar.setStyle?.({ style: 'DARK' })?.catch?.(() => {}); } catch (_) {}
  cacheStatusBarHeight(statusBar);
  syncStatusBar();
}
let nativeBackBound = false;
let nativeBackAttempts = 0;
function setupNativeBack() {
  if (nativeBackBound) return;
  const nativeApp = window.Capacitor?.Plugins?.App;
  if (!nativeApp || typeof nativeApp.addListener !== 'function') {
    if (nativeBackAttempts++ < 20) setTimeout(setupNativeBack, 250);
    return;
  }
  nativeBackBound = true;
  nativeApp.addListener('backButton', () => { navigateBack(); });
}
window.addEventListener('popstate', event => {
  if (document.querySelector('.search-view')) { closeSearch(); return; }
  if (document.querySelector('.toc-popup')) { closeToc(); return; }
  if (settingsOpen) { settingsOpen = false; flushPendingSettingsApply(); render(); return; }
  if (view === 'reader') return;
  const id = event.state?.id || state.lastReaderId;
  if (id && state.books.some(book => book.id === id)) openReader(id, { push: false });
});
window.addEventListener('resize', () => {
  if (searchViewportLock || document.querySelector('.search-view')) return;
  if (view === 'reader') { paginationCaches.clear(); positionedId = null; render(); }
});
window.addEventListener('pagehide', () => { try { saveState(activeBook()); } catch (_) {} });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') { try { saveState(activeBook()); } catch (_) {} return; }
  updateClock();
  scheduleClock();
  statusBarMode = null;
  syncStatusBar();
});
document.addEventListener('error', event => { const target = event.target; if (target instanceof HTMLImageElement && target.closest('.cover')) target.remove(); }, true);
if ('serviceWorker' in navigator) window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {}));
setupNativeBack();
setupStatusBar();
initBattery();
scheduleClock();
init();
