(() => {
  'use strict';

  const SESSION_KEY = 'gelobb-vendas-sessao';
  const PRICES_KEY = 'gelobb-vendas-precos';
  const LAST_KEY = 'gelobb-vendas-ultimo';
  const QUEUE_KEY = 'gelobb-vendas-fila';
  const ACCESS_KEY = 'gelobb-vendas-acessos';
  const EMPLOYEES_KEY = 'gelobb-vendas-funcionarios';
  const CATALOG_KEY = 'gelobb-vendas-produtos';
  // Escrita igual à da planilha de vendas (api/_lib/sales.js, PAYMENTS).
  const PAYMENT_LABELS = { dinheiro: 'DINHEIRO', pix: 'PIX', cartao: 'CARTÃO', a_receber: 'Á RECEBER', boleto: 'BOLETO' };
  const AVATAR_COLORS = ['#2741b5', '#1f7a4f', '#8a5a00', '#7a2fb5', '#b42318', '#0f6f86', '#5d6676'];
  const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
  const $ = id => document.getElementById(id);

  const screens = ['screenLoading', 'screenWho', 'screenPin', 'screenSale', 'screenDone', 'screenDay'].map($);
  const el = {
    peopleList: $('peopleList'), whoStatus: $('whoStatus'),
    pinBack: $('pinBack'), pinAvatar: $('pinAvatar'), pinName: $('pinName'),
    pinDots: $('pinDots'), pinStatus: $('pinStatus'), keypad: $('keypad'), pinSubmit: $('pinSubmit'),
    sellerAvatar: $('sellerAvatar'), sellerName: $('sellerName'), todaySummary: $('todaySummary'), todaySummaryText: $('todaySummaryText'), logoutButton: $('logoutButton'),
    dayCashLabel: $('dayCashLabel'), dayDelivered: $('dayDelivered'),
    saleForm: $('saleForm'), address: $('addressInput'), portaria: $('portariaToggle'),
    productList: $('productList'), productEmpty: $('productEmpty'), addProduct: $('addProduct'), addProductButton: $('addProductButton'),
    productPicker: $('productPicker'), productSearch: $('productSearch'), productResults: $('productResults'),
    notes: $('notesInput'), date: $('dateInput'), more: document.querySelector('.more'),
    saleStatus: $('saleStatus'), saleSummary: $('saleSummary'), totalValue: $('totalValue'), nextButton: $('nextButton'),
    doneHeading: $('doneHeading'), doneSheet: $('doneSheet'), doneReview: $('doneReview'),
    todayTiles: $('todayTiles'), todayCount: $('todayCount'), todayTotal: $('todayTotal'), todayCash: $('todayCash'), newSaleButton: $('newSaleButton'),
    doneDayButton: $('doneDayButton'), dayBack: $('dayBack'), dayHeading: $('dayHeading'), dayDate: $('dayDate'), dayQueue: $('dayQueue'),
    dayError: $('dayError'), dayContent: $('dayContent'), dayCash: $('dayCash'), dayStatus: $('dayStatus'), dayList: $('dayList'),
    dayHistory: $('dayHistory'), dayNewSale: $('dayNewSale'),
    doneMark: document.querySelector('.done-mark'), syncBar: $('syncBar'), syncText: $('syncText')
  };
  // Produtos da tela de venda: vêm da API (login e atualização) e ficam guardados no celular para
  // funcionar sem internet. cards: um cartão por produto mostrado na venda (id do produto → partes do cartão).
  let catalog = [];
  const cards = new Map();

  let session = readSession();
  catalog = (() => { const saved = readJson(CATALOG_KEY, []); return Array.isArray(saved) ? saved : []; })();
  let chosenEmployee = null;
  let pin = '';
  let clientRef = newRef();
  let submitting = false;
  // Último fechamento recebido do servidor: { today, history } (null sem internet).
  let dayData = null;

  // ---------- Utilidades ----------
  function readSession() {
    try {
      const value = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
      return value && typeof value.token === 'string' && value.employee ? value : null;
    } catch {
      return null;
    }
  }

  function saveSession(value) {
    session = value;
    if (value) localStorage.setItem(SESSION_KEY, JSON.stringify(value));
    else localStorage.removeItem(SESSION_KEY);
  }

  function newRef() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  function todayIso() {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  }

  function shiftIso(iso, days) {
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
  }

  function formatDate(iso) {
    const [y, m, d] = iso.split('-');
    return `${d}/${m}/${y}`;
  }

  function parseMoney(text) {
    const clean = String(text || '').trim().replace(/\s|R\$/g, '');
    if (!clean) return NaN;
    const normalized = clean.includes(',') ? clean.replace(/\./g, '').replace(',', '.') : clean;
    const value = Number(normalized);
    return Number.isFinite(value) ? Math.round(value * 100) / 100 : NaN;
  }

  function formatMoneyInput(value) {
    return value.toFixed(2).replace('.', ',');
  }

  function avatarColor(name) {
    let hash = 0;
    for (const char of name) hash = (hash * 31 + char.codePointAt(0)) >>> 0;
    return AVATAR_COLORS[hash % AVATAR_COLORS.length];
  }

  function paintAvatar(node, name) {
    node.textContent = name.trim().charAt(0).toLocaleUpperCase('pt-BR') || '?';
    node.style.backgroundColor = avatarColor(name);
  }

  function bump(node) {
    node.classList.remove('bump');
    void node.offsetWidth;
    node.classList.add('bump');
  }

  function show(screen) {
    screens.forEach(node => { node.hidden = node !== screen; });
    renderSyncBar();
    window.scrollTo(0, 0);
  }

  async function api(method, query, body, auth = true) {
    const headers = {};
    if (body) headers['Content-Type'] = 'application/json';
    const token = typeof auth === 'string' ? auth : auth && session ? session.token : '';
    if (token) headers.Authorization = `Bearer ${token}`;
    let response;
    try {
      response = await fetch(`/api/sales${query}`, {
        method, headers, body: body ? JSON.stringify(body) : undefined, cache: 'no-store', credentials: 'same-origin'
      });
    } catch {
      throw Object.assign(new Error('Sem internet. Confira a conexão e tente de novo.'), { offline: true });
    }
    let data = {};
    try { data = await response.json(); } catch { data = {}; }
    if (!response.ok) {
      // Erro do servidor (5xx) conta como "sem conexão": a venda fica na fila e tenta de novo.
      throw Object.assign(new Error(data.error || 'Algo deu errado. Tente de novo.'), { status: response.status, offline: response.status >= 500 });
    }
    return data;
  }

  function readJson(key, fallback) {
    try {
      const value = JSON.parse(localStorage.getItem(key) || 'null');
      return value === null ? fallback : value;
    } catch {
      return fallback;
    }
  }

  function writeJson(key, value) {
    localStorage.setItem(key, JSON.stringify(value));
  }

  // ---------- Entrada sem internet ----------
  // Depois de entrar uma vez com internet, o celular guarda um resumo do PIN (nunca o PIN)
  // e a sessão do funcionário, para ele conseguir entrar de novo sem conexão.
  const toBase64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));
  const fromBase64 = text => Uint8Array.from(atob(text), char => char.charCodeAt(0));

  async function pinDigest(pinValue, salt) {
    if (!window.crypto || !crypto.subtle) return '';
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pinValue), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 150000 }, key, 256);
    return toBase64(bits);
  }

  async function rememberAccess(employee, pinValue, token) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const digest = await pinDigest(pinValue, salt);
    if (!digest) return;
    const accesses = readJson(ACCESS_KEY, {});
    accesses[employee.id] = { employee, token, salt: toBase64(salt), digest };
    writeJson(ACCESS_KEY, accesses);
  }

  async function offlineAccess(employee, pinValue) {
    const access = readJson(ACCESS_KEY, {})[employee.id];
    if (!access) return null;
    const digest = await pinDigest(pinValue, fromBase64(access.salt));
    return digest && digest === access.digest ? access : null;
  }

  function forgetAccess(employeeId) {
    const accesses = readJson(ACCESS_KEY, {});
    delete accesses[employeeId];
    writeJson(ACCESS_KEY, accesses);
  }

  // ---------- Fila de vendas ----------
  // Toda venda entra primeiro na fila do celular e sai dela quando o servidor confirma.
  // O servidor ignora reenvios da mesma venda (clientRef), então tentar de novo é seguro.
  let flushing = null;

  function readQueue() {
    const queue = readJson(QUEUE_KEY, []);
    return Array.isArray(queue) ? queue : [];
  }

  function writeQueue(queue) {
    writeJson(QUEUE_KEY, queue);
    renderSyncBar();
    if (!screens[5].hidden) renderDay();
  }

  function updateQueued(clientRefValue, changes) {
    writeQueue(readQueue().map(item => item.clientRef === clientRefValue ? { ...item, ...changes } : item));
  }

  function removeQueued(clientRefValue) {
    writeQueue(readQueue().filter(item => item.clientRef !== clientRefValue));
  }

  function renderSyncBar(sending = false) {
    const queue = readQueue();
    const failed = queue.filter(item => item.error);
    const needLogin = queue.filter(item => !item.error && item.needsLogin);
    const waiting = queue.length - failed.length;
    el.syncBar.hidden = queue.length === 0 || !screens[0].hidden;
    el.syncBar.classList.toggle('is-sending', sending);
    el.syncBar.classList.toggle('is-error', !sending && failed.length > 0);
    const plural = count => `${count} ${count === 1 ? 'venda' : 'vendas'}`;
    if (sending) el.syncText.textContent = `Enviando ${plural(waiting)} para a planilha…`;
    else if (failed.length) el.syncText.textContent = `${plural(failed.length)} não ${failed.length === 1 ? 'foi aceita' : 'foram aceitas'} · toque para ver`;
    else if (needLogin.length) el.syncText.textContent = `${plural(needLogin.length)} na fila · entre de novo para enviar`;
    else el.syncText.textContent = `${plural(waiting)} ${waiting === 1 ? 'aguardando' : 'aguardando'} internet`;
  }

  async function sendQueued(item) {
    // Venda guardada por uma versão antiga do app (gelo e água em campos fixos): não tem lista de produtos.
    if (!Array.isArray(item.sale.items)) {
      const error = new Error('Esta venda foi guardada por uma versão antiga do app e não pode ser enviada. Descarte e lance de novo.');
      updateQueued(item.clientRef, { error: error.message, closed: false });
      return { failed: true, error };
    }
    try {
      const data = await api('POST', '', { action: 'sale', clientRef: item.clientRef, ...item.sale }, item.token);
      removeQueued(item.clientRef);
      item.sale.items.forEach(line => rememberPrice(line.productId, line.unitPrice));
      if (session && session.employee.id === item.employee.id) renderToday(data.today, data.history);
      return { ok: true, data };
    } catch (error) {
      if (error.offline) return { offline: true };
      if (error.status === 401) {
        updateQueued(item.clientRef, { needsLogin: true });
        if (session && session.token === item.token) {
          forgetAccess(item.employee.id);
          saveSession(null);
        }
        return { needsLogin: true, error };
      }
      // 409 = o dia da venda já foi conferido pelo admin. A venda é de dinheiro recebido:
      // nunca oferecer descartar; ela fica guardada até o admin reabrir o dia.
      updateQueued(item.clientRef, { error: error.message, closed: error.status === 409 });
      return { failed: true, error };
    }
  }

  function flushQueue() {
    if (flushing) return flushing;
    flushing = (async () => {
      let sent = 0;
      const pending = readQueue().filter(item => !item.error && !item.needsLogin);
      if (pending.length) renderSyncBar(true);
      for (const item of pending) {
        const result = await sendQueued(item);
        if (result.offline) break;
        if (result.ok) sent += 1;
      }
      return sent;
    })().finally(() => {
      flushing = null;
      renderSyncBar();
    });
    return flushing;
  }

  el.syncBar.addEventListener('click', () => {
    const failed = readQueue().filter(item => item.error);
    if (!failed.length) {
      flushQueue();
      return;
    }
    failed.forEach(item => {
      const total = money.format(saleTotal(item.sale));
      if (item.closed) {
        const text = `Venda de ${formatDate(item.sale.saleDate)} (${item.employee.name}, ${total}) não foi aceita:\n${item.error}\n\nEla continua guardada no celular. Depois que o admin reabrir o dia, toque em OK para enviar de novo.`;
        if (window.confirm(text)) updateQueued(item.clientRef, { error: '', closed: false });
        return;
      }
      const text = `Venda de ${formatDate(item.sale.saleDate)} (${item.employee.name}, ${total}) não foi aceita:\n${item.error}\n\nOK = descartar esta venda · Cancelar = manter na fila e tentar de novo`;
      if (window.confirm(text)) removeQueued(item.clientRef);
      else updateQueued(item.clientRef, { error: '' });
    });
    flushQueue();
  });
  window.addEventListener('online', () => flushQueue());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) flushQueue(); });
  setInterval(() => { if (readQueue().length && navigator.onLine !== false) flushQueue(); }, 30000);

  // ---------- Entrada ----------
  async function showWho() {
    show(screens[1]);
    el.whoStatus.textContent = 'Carregando nomes…';
    el.peopleList.replaceChildren();
    try {
      let employees;
      try {
        ({ employees } = await api('GET', '?view=employees', null, false));
        writeJson(EMPLOYEES_KEY, employees);
        el.whoStatus.textContent = employees.length ? '' : 'Nenhum funcionário cadastrado. Peça ao administrador para cadastrar você no painel.';
      } catch (error) {
        employees = readJson(EMPLOYEES_KEY, []);
        if (!error.offline || !employees.length) throw error;
        el.whoStatus.textContent = 'Sem internet. Entra quem já usou este celular antes.';
      }
      const lastId = localStorage.getItem(LAST_KEY);
      employees.forEach((employee, index) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'person';
        button.style.animationDelay = `${Math.min(index, 10) * 0.05}s`;
        const avatar = document.createElement('span');
        avatar.className = `avatar tone-${index % 4}`;
        avatar.setAttribute('aria-hidden', 'true');
        avatar.textContent = employee.name.trim().charAt(0).toLocaleUpperCase('pt-BR') || '?';
        const name = document.createElement('span');
        name.className = 'person-name';
        name.textContent = employee.name;
        button.append(avatar, name);
        if (lastId && String(employee.id) === lastId) {
          const badge = document.createElement('span');
          badge.className = 'person-badge';
          badge.textContent = 'Último';
          button.append(badge);
          button.setAttribute('aria-label', `${employee.name} (último a vender neste aparelho)`);
        }
        button.addEventListener('click', () => showPin(employee));
        el.peopleList.append(button);
      });
    } catch (error) {
      el.whoStatus.textContent = error.message;
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'link-button';
      retry.textContent = 'Tentar de novo';
      retry.addEventListener('click', showWho);
      el.peopleList.append(retry);
    }
  }

  function renderPin() {
    el.pinDots.replaceChildren();
    const slots = Math.max(4, pin.length);
    for (let i = 0; i < slots; i++) {
      const dot = document.createElement('span');
      if (i < pin.length) dot.className = 'on';
      el.pinDots.append(dot);
    }
    el.pinDots.setAttribute('aria-label', pin.length ? `${pin.length} ${pin.length === 1 ? 'dígito digitado' : 'dígitos digitados'}` : 'Nenhum dígito digitado');
    el.pinSubmit.disabled = pin.length < 4;
  }

  function showPin(employee) {
    chosenEmployee = employee;
    el.pinName.textContent = employee.name;
    paintAvatar(el.pinAvatar, employee.name);
    pin = '';
    el.pinStatus.textContent = '';
    renderPin();
    show(screens[2]);
  }

  function pressKey(key) {
    if (el.pinSubmit.dataset.busy) return;
    el.pinStatus.textContent = '';
    if (key === 'back') pin = pin.slice(0, -1);
    else if (key === 'enter') return submitPin();
    else if (/^\d$/.test(key) && pin.length < 6) pin += key;
    renderPin();
  }

  async function submitPin() {
    if (!/^\d{4,6}$/.test(pin)) {
      el.pinStatus.textContent = 'O PIN tem de 4 a 6 números.';
      return;
    }
    el.pinSubmit.dataset.busy = '1';
    el.pinSubmit.disabled = true;
    el.pinSubmit.textContent = 'Entrando…';
    try {
      let data;
      try {
        data = await api('POST', '', { action: 'login', employeeId: chosenEmployee.id, pin }, false);
      } catch (error) {
        if (!error.offline) throw error;
        const access = await offlineAccess(chosenEmployee, pin);
        if (!access) {
          throw new Error(readJson(ACCESS_KEY, {})[chosenEmployee.id]
            ? 'PIN incorreto.'
            : 'Sem internet. Na primeira vez neste celular é preciso entrar com internet.');
        }
        data = { token: access.token, employee: access.employee, today: null };
      }
      saveSession({ token: data.token, employee: data.employee });
      localStorage.setItem(LAST_KEY, String(chosenEmployee.id));
      if (data.today) {
        await rememberAccess(data.employee, pin, data.token);
        // Vendas guardadas com uma sessão antiga deste funcionário passam a usar a nova.
        writeQueue(readQueue().map(item => item.employee.id === data.employee.id ? { ...item, token: data.token, needsLogin: false } : item));
      }
      startSale(data.today, data.history, data.products);
      flushQueue();
    } catch (error) {
      el.pinStatus.textContent = error.message;
      pin = '';
      el.pinDots.classList.remove('shake');
      void el.pinDots.offsetWidth;
      el.pinDots.classList.add('shake');
    } finally {
      delete el.pinSubmit.dataset.busy;
      el.pinSubmit.textContent = 'Entrar';
      renderPin();
    }
  }

  el.pinBack.addEventListener('click', showWho);
  el.keypad.addEventListener('click', event => {
    const button = event.target.closest('[data-key]');
    if (button && !button.disabled) pressKey(button.dataset.key);
  });
  document.addEventListener('keydown', event => {
    if (screens[2].hidden || event.altKey || event.ctrlKey || event.metaKey) return;
    if (/^\d$/.test(event.key)) pressKey(event.key);
    else if (event.key === 'Backspace') pressKey('back');
    else if (event.key === 'Enter' && pin.length >= 4) { event.preventDefault(); pressKey('enter'); }
  });

  function saleHasData() {
    const sale = currentSale();
    return Boolean(el.address.value.trim() || sale.items.length || sale.payment);
  }

  function logout() {
    saveSession(null);
    showWho();
  }
  el.logoutButton.addEventListener('click', () => {
    if (saleHasData() && !window.confirm('Descartar esta venda e trocar de funcionário?')) return;
    logout();
  });

  const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;
  const STATUS_TEXT = { pendente: 'Aguardando conferência', conferido: 'Conferido pelo admin', diferenca: 'Conferido com diferença' };

  // Texto da situação do dia, com o valor da diferença quando houver.
  function closingText(closing) {
    if (!closing) return '';
    if (closing.status === 'pendente') return closing.reopened ? 'Corrigido pelo admin · aguardando nova conferência' : STATUS_TEXT.pendente;
    if (closing.status === 'conferido') return STATUS_TEXT.conferido;
    const amount = money.format(Math.abs(closing.difference));
    return closing.difference < 0 ? `Faltaram ${amount} na conferência` : `Sobraram ${amount} na conferência`;
  }

  function renderToday(today, history) {
    dayData = today ? { today, history: Array.isArray(history) ? history : [] } : null;
    if (!today) {
      el.todayTiles.hidden = true;
      el.todaySummaryText.textContent = 'Sem internet agora';
      el.todaySummary.classList.remove('is-closed');
      return;
    }
    // Dia já conferido (ou reaberto pelo admin): avisa antes de preencher a venda.
    const closed = today.closing && (today.closing.status !== 'pendente' || today.closing.reopened);
    el.todaySummary.classList.toggle('is-closed', Boolean(closed));
    el.todaySummaryText.textContent = closed
      ? 'Hoje já foi fechado pelo admin. Vendas de hoje: fale com ele.'
      : today.count
        ? `Hoje: ${plural(today.count, 'venda', 'vendas')} · ${money.format(today.cash || 0)} em dinheiro`
        : 'Hoje: nenhuma venda';
    el.todayCount.textContent = plural(today.count || 0, 'venda', 'vendas');
    el.todayTotal.textContent = money.format(today.total || 0);
    el.todayCash.textContent = money.format(today.cash || 0);
    el.todayTiles.hidden = false;
    if (!screens[5].hidden) renderDay();
  }

  // Vendas deste funcionário que ainda estão só no celular.
  function queuedForMe() {
    return session ? readQueue().filter(item => item.employee.id === session.employee.id) : [];
  }

  function dayRow(label, value, note) {
    const row = document.createElement('div');
    const dt = document.createElement('dt');
    dt.textContent = label;
    const dd = document.createElement('dd');
    dd.textContent = value;
    if (note) {
      const small = document.createElement('span');
      small.className = 'day-note';
      small.textContent = note;
      dd.append(small);
    }
    row.append(dt, dd);
    return row;
  }

  // closing null = dia sem vendas: não há nada para conferir.
  function statusBadge(closing) {
    const badge = document.createElement('span');
    badge.className = `day-status is-${closing ? closing.status : 'vazio'}`;
    badge.textContent = closing ? closingText(closing) : 'Nenhuma venda para conferir';
    return badge;
  }

  function renderDay() {
    const queued = queuedForMe();
    const refused = queued.filter(item => item.closed).length;
    const waiting = queued.length - refused;
    const warnings = [];
    if (refused) warnings.push(`${plural(refused, 'venda guardada no celular foi recusada', 'vendas guardadas no celular foram recusadas')} porque o dia já foi fechado. Fale com o admin.`);
    if (waiting) warnings.push(`${plural(waiting, 'venda ainda não foi enviada', 'vendas ainda não foram enviadas')}. O fechamento está incompleto até elas serem enviadas.`);
    el.dayQueue.hidden = warnings.length === 0;
    el.dayQueue.textContent = warnings.join(' ');
    if (!dayData) {
      el.dayContent.hidden = true;
      el.dayDate.textContent = formatDate(todayIso());
      el.dayError.textContent = 'Sem internet. O fechamento aparece quando a conexão voltar.';
      return;
    }
    const { today, history } = dayData;
    el.dayError.textContent = '';
    el.dayContent.hidden = false;
    el.dayDate.textContent = `Hoje, ${formatDate(today.date)}`;
    el.dayCash.textContent = money.format(today.cash || 0);
    // Depois da conferência o dinheiro já foi entregue: mostra quanto, em vez de "a devolver".
    const confirmed = today.closing && today.closing.status !== 'pendente';
    el.dayCashLabel.textContent = confirmed ? 'Dinheiro do dia' : 'Dinheiro a devolver';
    el.dayDelivered.hidden = !confirmed;
    el.dayDelivered.textContent = confirmed ? `Você entregou ${money.format(today.closing.deliveredCash)}` : '';
    const status = statusBadge(today.count || confirmed || today.closing.reopened ? today.closing : null);
    status.id = 'dayStatus';
    el.dayStatus.replaceWith(status);
    el.dayStatus = status;

    const by = today.byPayment || {};
    const line = code => {
      const entry = by[code] || { count: 0, total: 0 };
      return [money.format(entry.total), entry.count ? plural(entry.count, 'venda', 'vendas') : ''];
    };
    el.dayList.replaceChildren(
      dayRow('Dinheiro', ...line('dinheiro')),
      dayRow('PIX', ...line('pix')),
      dayRow('Cartão', ...line('cartao')),
      dayRow('Boleto', ...line('boleto')),
      dayRow('Á receber', ...line('a_receber')),
      dayRow('Total do dia', money.format(today.total || 0), plural(today.count || 0, 'venda', 'vendas'))
    );
    el.dayList.lastElementChild.classList.add('day-total');

    el.dayHistory.replaceChildren();
    if (!history.length) {
      const empty = document.createElement('li');
      empty.className = 'day-empty';
      empty.textContent = 'Nenhuma venda nos últimos 7 dias.';
      el.dayHistory.append(empty);
      return;
    }
    history.forEach(day => {
      const item = document.createElement('li');
      const top = document.createElement('div');
      top.className = 'day-history-top';
      const date = document.createElement('strong');
      date.textContent = formatDate(day.date);
      const cash = document.createElement('span');
      const delivered = day.closing.status !== 'pendente' ? ` · entregue ${money.format(day.closing.deliveredCash)}` : '';
      cash.textContent = `${money.format(day.cash || 0)} em dinheiro${delivered}`;
      top.append(date, cash);
      item.append(top, statusBadge(day.closing));
      el.dayHistory.append(item);
    });
  }

  function showDay() {
    renderDay();
    show(screens[5]);
    el.dayHeading.focus();
    // Atualiza em segundo plano (o admin pode ter conferido desde a última venda).
    api('GET', '?view=me')
      .then(data => renderToday(data.today, data.history))
      .catch(() => {});
  }

  function backToSale() {
    show(screens[3]);
  }
  el.todaySummary.addEventListener('click', showDay);
  el.doneDayButton.addEventListener('click', showDay);
  el.dayBack.addEventListener('click', backToSale);
  el.dayNewSale.addEventListener('click', () => {
    resetSale();
    show(screens[3]);
  });

  // ---------- Venda ----------
  function payment() {
    const checked = el.saleForm.querySelector('input[name="payment"]:checked');
    return checked ? checked.value : '';
  }

  // Valores usados por último neste aparelho, por produto: { [id do produto]: [valor, ...] }.
  function readPrices() {
    try { return JSON.parse(localStorage.getItem(PRICES_KEY) || '{}') || {}; } catch { return {}; }
  }

  function rememberPrice(productId, value) {
    if (!(value > 0)) return;
    const prices = readPrices();
    const list = (Array.isArray(prices[productId]) ? prices[productId] : []).filter(item => item !== value);
    prices[productId] = [value, ...list].slice(0, 4);
    localStorage.setItem(PRICES_KEY, JSON.stringify(prices));
  }

  function savedPrices(productId) {
    const saved = readPrices()[productId];
    return Array.isArray(saved) ? saved.filter(value => value > 0) : [];
  }

  // Valores rápidos: os últimos usados e o preço sugerido do produto (cadastrado no painel).
  function quickValues(product) {
    const suggested = product.defaultPrice > 0 ? [product.defaultPrice] : [];
    return Array.from(new Set([...savedPrices(product.id), ...suggested])).slice(0, 4);
  }

  function loadCatalog(list) {
    if (!Array.isArray(list) || !list.length) return;
    catalog = list;
    writeJson(CATALOG_KEY, list);
  }

  const searchKey = text => String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const capitalize = text => (text ? text.charAt(0).toLocaleUpperCase('pt-BR') + text.slice(1) : '');
  const productName = productId => {
    const product = catalog.find(entry => entry.id === productId);
    return product ? product.name : 'Produto';
  };

  // Cartão de um produto na tela de venda: nome, quantidade (− e +) e, com quantidade, o valor de cada unidade.
  function addCard(product) {
    if (cards.has(product.id)) return cards.get(product.id);
    const make = (tag, className, text) => {
      const node = document.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined) node.textContent = text;
      return node;
    };
    const stepper = (delta, symbol, label) => {
      const button = make('button', `round ${delta < 0 ? 'minus' : 'plus'}`, symbol);
      button.type = 'button';
      button.dataset.step = product.id;
      button.dataset.delta = String(delta);
      button.setAttribute('aria-label', `${label} ${product.name}`);
      return button;
    };
    const card = make('div', 'product');
    card.dataset.productId = product.id;
    const row = make('div', 'product-row');
    const text = make('div', 'product-text');
    const sub = make('span', '', capitalize(product.unitPlural));
    text.append(make('strong', '', product.name), sub);
    const qty = make('input', 'qty');
    qty.type = 'number'; qty.inputMode = 'numeric'; qty.min = '0'; qty.max = '100000'; qty.value = '0';
    qty.setAttribute('aria-label', `Quantidade de ${product.name} (${product.unitPlural})`);
    row.append(text, stepper(-1, '−', 'Diminuir'), qty, stepper(1, '+', 'Aumentar'));
    const price = make('div', 'price');
    price.hidden = true;
    const quick = make('div', 'quick');
    quick.setAttribute('role', 'group');
    quick.setAttribute('aria-label', `Valores rápidos de ${product.name}`);
    const wrap = make('span', 'money-input');
    wrap.hidden = true;
    const input = make('input');
    input.type = 'text'; input.inputMode = 'decimal'; input.placeholder = '0,00'; input.autocomplete = 'off';
    input.setAttribute('aria-label', `Outro valor de ${product.name}`);
    const currency = make('span', '', 'R$');
    currency.setAttribute('aria-hidden', 'true');
    wrap.append(currency, input);
    price.append(make('span', 'price-label', `Valor de cada ${product.unit}`), quick, wrap);
    card.append(row, price);
    el.productList.append(card);
    const parts = { product, card, qty, sub, price, quick, wrap, input, unitLabel: capitalize(product.unitPlural) };
    cards.set(product.id, parts);
    return parts;
  }

  // Monta a lista da venda: os produtos em destaque; os outros entram por "+ Adicionar produto".
  // Sem nenhum em destaque, mostra os dois primeiros do cadastro.
  function renderProducts() {
    cards.clear();
    el.productList.replaceChildren();
    const featured = catalog.filter(product => product.featured);
    const shown = featured.length ? featured : catalog.slice(0, 2);
    shown.forEach(addCard);
    el.productEmpty.hidden = catalog.length > 0;
    el.addProduct.hidden = catalog.length <= shown.length;
    closePicker();
  }

  function closePicker() {
    el.productPicker.hidden = true;
    el.productSearch.value = '';
    el.addProductButton.setAttribute('aria-expanded', 'false');
  }

  function renderPickerResults() {
    const term = searchKey(el.productSearch.value).trim();
    const found = catalog.filter(product => !cards.has(product.id) && (!term || searchKey(`${product.name} ${product.group}`).includes(term)));
    el.productResults.replaceChildren();
    if (!found.length) {
      const empty = document.createElement('li');
      empty.className = 'picker-empty';
      const inSale = term && catalog.some(product => cards.has(product.id) && searchKey(`${product.name} ${product.group}`).includes(term));
      empty.textContent = inSale ? 'Esse produto já está na venda.' : term ? 'Nenhum produto encontrado.' : 'Todos os produtos já estão na venda.';
      el.productResults.append(empty);
      return;
    }
    found.slice(0, 30).forEach(product => {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.productId = product.id;
      button.textContent = product.group ? `${product.name} · ${product.group}` : product.name;
      item.append(button);
      el.productResults.append(item);
    });
  }

  el.addProductButton.addEventListener('click', () => {
    const open = el.productPicker.hidden;
    el.productPicker.hidden = !open;
    el.addProductButton.setAttribute('aria-expanded', String(open));
    if (open) {
      renderPickerResults();
      el.productPicker.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el.productSearch.focus({ preventScroll: true });
    }
  });
  el.productSearch.addEventListener('input', renderPickerResults);
  el.productResults.addEventListener('click', event => {
    const button = event.target.closest('[data-product-id]');
    const product = button && catalog.find(entry => entry.id === button.dataset.productId);
    if (!product) return;
    const card = addCard(product);
    closePicker();
    setQty(card, 1);
    card.card.scrollIntoView({ block: 'center', behavior: 'smooth' });
  });

  function renderQuick(card) {
    const current = parseMoney(card.input.value);
    const values = quickValues(card.product);
    const isOther = card.wrap.dataset.other === '1' || (current > 0 && !values.includes(current));
    card.quick.replaceChildren();
    values.forEach(value => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = money.format(value);
      button.setAttribute('aria-pressed', String(!isOther && current === value));
      button.addEventListener('click', () => {
        card.wrap.dataset.other = '';
        card.input.value = formatMoneyInput(value);
        refresh();
      });
      card.quick.append(button);
    });
    const other = document.createElement('button');
    other.type = 'button';
    other.className = 'other';
    other.textContent = 'Outro';
    other.setAttribute('aria-pressed', String(isOther));
    other.addEventListener('click', () => {
      card.wrap.dataset.other = '1';
      card.input.value = '';
      refresh();
      card.input.focus();
    });
    card.quick.append(other);
    card.wrap.hidden = !isOther;
  }

  function qtyValue(input) {
    const value = Number(input.value);
    return Number.isInteger(value) && value > 0 ? value : 0;
  }

  function isPortaria() {
    return el.portaria.getAttribute('aria-pressed') === 'true';
  }

  function currentSale() {
    const items = [];
    cards.forEach(card => {
      const qty = qtyValue(card.qty);
      if (qty) items.push({ productId: card.product.id, qty, unitPrice: parseMoney(card.input.value) });
    });
    return {
      address: isPortaria() ? 'Portaria' : el.address.value.trim(),
      items,
      payment: payment(),
      notes: el.notes.value.trim(),
      saleDate: el.date.value || todayIso()
    };
  }

  function saleTotal(sale) {
    const total = (Array.isArray(sale.items) ? sale.items : [])
      .reduce((sum, item) => sum + (item.qty > 0 && item.unitPrice > 0 ? item.qty * item.unitPrice : 0), 0);
    return Math.round(total * 100) / 100;
  }

  // O que ainda falta para registrar a venda: [mensagem, campo a focar].
  function missing(sale) {
    if (!sale.items.length) return ['Adicione um produto', el.productList.querySelector('.plus') || el.addProductButton];
    const unpriced = sale.items.find(item => !(item.unitPrice > 0));
    if (unpriced) {
      const card = cards.get(unpriced.productId);
      return [`Escolha o valor de ${card.product.name}`, card.quick.querySelector('button')];
    }
    if (!sale.payment) return ['Escolha o pagamento', el.saleForm.querySelector('input[name="payment"]')];
    if (!sale.address) return ['Informe o endereço', el.address];
    return null;
  }

  function refresh() {
    const sale = currentSale();
    cards.forEach(card => {
      const qty = qtyValue(card.qty);
      const unit = parseMoney(card.input.value);
      card.card.classList.toggle('active', qty > 0);
      card.price.hidden = qty === 0;
      card.sub.textContent = qty && unit > 0 ? `${qty} × ${money.format(unit)}` : card.unitLabel;
      if (qty) renderQuick(card);
    });
    const parts = sale.items.map(item => `${item.qty} ${productName(item.productId)}`);
    el.saleSummary.textContent = parts.length ? parts.join(' + ') : 'Total';
    const total = money.format(saleTotal(sale));
    if (el.totalValue.textContent !== total) {
      el.totalValue.textContent = total;
      bump(el.totalValue);
    }
    const need = missing(sale);
    if (!submitting) el.nextButton.textContent = need ? need[0] : 'Registrar venda';
    el.nextButton.classList.toggle('incomplete', Boolean(need));
  }

  function setQty(card, value) {
    const before = qtyValue(card.qty);
    const next = Math.max(0, Math.min(100000, value));
    card.qty.value = String(next);
    if (before === 0 && next > 0 && !(parseMoney(card.input.value) > 0)) {
      const last = savedPrices(card.product.id)[0] || (card.product.defaultPrice > 0 ? card.product.defaultPrice : 0);
      if (last) card.input.value = formatMoneyInput(last);
    }
    if (next === 0) {
      card.input.value = '';
      card.wrap.dataset.other = '';
    }
    bump(card.qty);
    el.saleStatus.textContent = '';
    refresh();
  }

  function fillReview(list, sale, extra) {
    const rows = [
      ['Funcionário', session ? session.employee.name : ''],
      ['Endereço', sale.address],
      ...(Array.isArray(sale.items) ? sale.items : []).map(item => [productName(item.productId), `${item.qty} × ${money.format(item.unitPrice)} = ${money.format(item.qty * item.unitPrice)}`]),
      sale.payment ? ['Pagamento', PAYMENT_LABELS[sale.payment]] : null,
      ['Data', formatDate(sale.saleDate)],
      sale.notes ? ['Observação', sale.notes] : null,
      ...(extra || [])
    ].filter(Boolean);
    list.replaceChildren();
    rows.forEach(([label, value]) => {
      const row = document.createElement('div');
      const dt = document.createElement('dt');
      dt.textContent = label;
      const dd = document.createElement('dd');
      dd.textContent = value;
      row.append(dt, dd);
      list.append(row);
    });
  }

  function setPortaria(on) {
    el.portaria.setAttribute('aria-pressed', String(on));
    el.address.hidden = on;
    if (on) el.address.value = '';
  }

  function resetSale() {
    el.saleForm.reset();
    renderProducts();
    setPortaria(false);
    el.more.open = false;
    el.date.max = todayIso();
    el.date.min = shiftIso(todayIso(), -7);
    el.date.value = todayIso();
    el.saleStatus.textContent = '';
    clientRef = newRef();
    refresh();
    window.scrollTo(0, 0);
  }

  function startSale(today, history, products) {
    const name = session.employee.name;
    loadCatalog(products);
    paintAvatar(el.sellerAvatar, name);
    el.sellerName.textContent = name;
    renderToday(today, history);
    resetSale();
    show(screens[3]);
  }

  el.portaria.addEventListener('click', () => {
    setPortaria(!isPortaria());
    if (!isPortaria()) el.address.focus();
    el.saleStatus.textContent = '';
    refresh();
  });
  const cardOf = node => {
    const holder = node.closest('.product');
    return holder ? cards.get(holder.dataset.productId) : null;
  };
  el.saleForm.addEventListener('click', event => {
    const button = event.target.closest('[data-step]');
    const card = button && cards.get(button.dataset.step);
    if (card) setQty(card, qtyValue(card.qty) + Number(button.dataset.delta));
  });
  el.saleForm.addEventListener('change', event => {
    if (event.target.name === 'payment') refresh();
    const card = event.target.classList.contains('qty') ? cardOf(event.target) : null;
    if (card) setQty(card, qtyValue(event.target));
  });
  el.saleForm.addEventListener('input', event => {
    el.saleStatus.textContent = '';
    if (event.target === el.address || event.target.closest('.money-input')) {
      const sale = currentSale();
      el.totalValue.textContent = money.format(saleTotal(sale));
      const need = missing(sale);
      el.nextButton.textContent = need ? need[0] : 'Registrar venda';
      el.nextButton.classList.toggle('incomplete', Boolean(need));
      cards.forEach(card => {
        const qty = qtyValue(card.qty), unit = parseMoney(card.input.value);
        card.sub.textContent = qty && unit > 0 ? `${qty} × ${money.format(unit)}` : card.unitLabel;
      });
    }
  });
  el.saleForm.addEventListener('focusout', event => {
    if (!event.target.closest('.money-input')) return;
    const value = parseMoney(event.target.value);
    if (value > 0) event.target.value = formatMoneyInput(value);
  });

  el.saleForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (submitting) return;
    const sale = currentSale();
    const need = missing(sale);
    if (need) {
      el.saleStatus.textContent = `${need[0]}.`;
      if (need[1]) need[1].focus();
      return;
    }
    submitting = true;
    el.nextButton.disabled = true;
    el.nextButton.textContent = 'Registrando…';
    el.saleStatus.textContent = '';
    const item = { clientRef, sale, employee: session.employee, token: session.token, savedAt: new Date().toISOString() };
    writeQueue([...readQueue().filter(entry => entry.clientRef !== clientRef), item]);
    try {
      await flushing;
      const result = await sendQueued(item);
      if (result.ok) showDone(sale, result.data);
      else if (result.offline) showDone(sale, null);
      else if (result.needsLogin) {
        window.alert(`${result.error.message} A venda ficou guardada no celular e será enviada quando você entrar de novo.`);
        showWho();
      } else {
        removeQueued(clientRef);
        el.saleStatus.textContent = `${result.error.message} A venda ainda não foi registrada.`;
        el.saleStatus.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    } finally {
      submitting = false;
      el.nextButton.disabled = false;
      refresh();
      flushQueue();
    }
  });

  function showDone(sale, data) {
    const offline = !data;
    fillReview(el.doneReview, sale, [['Total', money.format(offline ? saleTotal(sale) : data.sale.total)]]);
    el.doneMark.classList.toggle('is-offline', offline);
    el.doneHeading.textContent = offline ? 'Venda guardada' : 'Venda registrada';
    el.doneSheet.textContent = offline
      ? 'Sem internet agora. A venda fica no celular e vai para a planilha sozinha quando a conexão voltar.'
      : data.sale.sheetStatus === 'synced'
        ? 'Já está na planilha.'
        : 'Venda salva. O backup na planilha é automático.';
    if (offline) el.todayTiles.hidden = true;
    else renderToday(data.today, data.history);
    show(screens[4]);
    el.doneHeading.focus();
  }

  el.newSaleButton.addEventListener('click', () => {
    resetSale();
    show(screens[3]);
  });

  // ---------- Início ----------
  async function boot() {
    if (!session) {
      showWho();
      return;
    }
    try {
      const data = await api('GET', '?view=me');
      saveSession({ token: session.token, employee: data.employee });
      startSale(data.today, data.history, data.products);
    } catch (error) {
      if (error.status === 401) {
        saveSession(null);
        showWho();
        return;
      }
      // Sem internet ou servidor fora do ar: mantém o login e deixa preencher a venda.
      startSale(null);
      el.todaySummary.textContent = error.offline ? 'Sem internet' : error.message;
    }
  }

  boot().finally(() => {
    renderSyncBar();
    flushQueue();
  });

  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
  }
})();
