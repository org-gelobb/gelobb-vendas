// App de vendas dos funcionários: lista de nomes, entrada com PIN e registro de vendas.
const {
  SALE_COLUMNS,
  PublicError,
  uuidPattern,
  sendError,
  baseHeaders,
  createAdminClient,
  signSession,
  readSession,
  verifyPin,
  validPin,
  todayInSaoPaulo,
  addDays,
  parseSaleInput,
  loadProducts,
  insertSales,
  publicProduct,
  CLOSING_COLUMNS,
  summarizeDay,
  publicClosing,
  missingTable,
  publicSale,
  employeeDirectory,
  handleFailure
} = require('./_lib/sales');
const { recordAccess } = require('./_lib/audit');

const EMPLOYEE_BACKDATE_DAYS = 7;

async function getEmployeeFromSession(request, client) {
  const claims = readSession(request);
  if (!claims) return null;
  // O nome vem da Pessoa (painel): quem foi desativado ou arquivado não entra mais.
  const directory = await employeeDirectory(client);
  const data = directory.find(entry => entry.id === claims.sub);
  if (!data || !data.shown || data.sessionVersion !== claims.v) return null;
  return { id: data.id, name: data.name, session_version: data.sessionVersion };
}

// Fechamento do vendedor: hoje e os 7 dias anteriores (a mesma janela em que ele pode lançar
// venda com data para trás). today mantém count, total e recent para versões antigas do app.
async function dayReport(client, employee) {
  const today = todayInSaoPaulo();
  const from = addDays(today, -EMPLOYEE_BACKDATE_DAYS);
  const { data: sales, error } = await client
    .from('sales')
    .select(SALE_COLUMNS)
    .eq('employee_id', employee.id)
    .gte('sale_date', from)
    .lte('sale_date', today)
    .order('created_at', { ascending: false })
    .limit(2000);
  if (error) throw error;

  const closings = new Map();
  const { data: closingRows, error: closingError } = await client
    .from('sales_closings')
    .select(CLOSING_COLUMNS)
    .eq('employee_id', employee.id)
    .gte('closing_date', from)
    .lte('closing_date', today);
  // Sem a migração do fechamento, o app continua funcionando, só sem a conferência.
  if (closingError && !missingTable(closingError)) throw closingError;
  (closingRows || []).forEach(row => closings.set(row.closing_date, row));

  const day = date => {
    const daySales = sales.filter(sale => sale.sale_date === date);
    return { date, ...summarizeDay(daySales), closing: publicClosing(closings.get(date)), sales: daySales };
  };
  const { sales: todaySales, ...todayInfo } = day(today);
  const history = [];
  for (let offset = 1; offset <= EMPLOYEE_BACKDATE_DAYS; offset++) {
    const { sales: daySales, ...info } = day(addDays(today, -offset));
    if (daySales.length || closings.has(info.date)) history.push(info);
  }
  return { today: { ...todayInfo, recent: todaySales.slice(0, 5).map(publicSale) }, history };
}

// Produtos ativos, na ordem do cadastro: a lista que o funcionário vê na tela de venda.
async function activeProducts(client) {
  return [...(await loadProducts(client)).values()].filter(product => product.active).map(publicProduct);
}

async function closedDay(client, employeeId, date) {
  const { data, error } = await client
    .from('sales_closings')
    .select('id')
    .eq('employee_id', employeeId)
    .eq('closing_date', date)
    .maybeSingle();
  if (error) {
    if (missingTable(error)) return false;
    throw error;
  }
  return Boolean(data);
}

async function login(request, response, client, body) {
  const employeeId = typeof body.employeeId === 'string' ? body.employeeId : '';
  const pin = typeof body.pin === 'string' ? body.pin : '';
  if (!uuidPattern.test(employeeId) || !validPin(pin)) {
    sendError(response, 400, 'Escolha seu nome e digite o PIN de 4 a 6 números.');
    return;
  }
  // Reserva a tentativa no banco (com a linha travada) ANTES de conferir o PIN, para que
  // tentativas simultâneas não passem do limite. Veja 20261209120000_sales_login_lock.sql.
  const { data: rows, error } = await client.rpc('sales_begin_login', { p_employee_id: employeeId });
  if (error) throw error;
  const attempt = Array.isArray(rows) ? rows[0] : rows;
  if (!attempt || attempt.result === 'missing') {
    await recordAccess(client, request, { employeeId, action: 'login_blocked', meta: { reason: 'inativo' } });
    sendError(response, 401, 'Funcionário não encontrado ou desativado.');
    return;
  }
  if (attempt.result === 'locked') {
    const lockedEntry = (await employeeDirectory(client)).find(item => item.id === employeeId);
    await recordAccess(client, request, {
      employeeId, name: lockedEntry && lockedEntry.name, personId: lockedEntry && lockedEntry.personId,
      action: 'login_blocked', meta: { reason: 'bloqueado', lock_minutes: attempt.lock_minutes }
    });
    sendError(response, 429, `Muitas tentativas erradas. Aguarde ${attempt.lock_minutes} minuto(s) ou peça ao administrador para redefinir seu PIN.`);
    return;
  }

  const directory = await employeeDirectory(client);
  const entry = directory.find(item => item.id === employeeId);
  const employee = {
    id: employeeId,
    name: entry ? entry.name : attempt.employee_name,
    session_version: attempt.employee_session_version
  };

  const who = { employeeId, name: employee.name, personId: entry && entry.personId };
  if (!verifyPin(pin, attempt.employee_pin_hash)) {
    // Errou o PIN: registra qual funcionário errou e, se esta tentativa travou o acesso, o bloqueio.
    await recordAccess(client, request, attempt.lock_minutes
      ? { ...who, action: 'locked', meta: { lock_minutes: attempt.lock_minutes } }
      : { ...who, action: 'login_failed', meta: { attempts_left: attempt.attempts_left } });
    sendError(response, 401, attempt.lock_minutes
      ? `PIN incorreto. Acesso bloqueado por ${attempt.lock_minutes} minutos.`
      : `PIN incorreto. Restam ${attempt.attempts_left} tentativa(s).`);
    return;
  }

  // PIN certo: zera o contador, tira o bloqueio da última rodada e o histórico de bloqueios.
  const { error: resetError } = await client
    .from('sales_employees')
    .update({ failed_attempts: 0, locked_until: null, lock_strikes: 0 })
    .eq('id', employee.id);
  if (resetError) throw resetError;
  await recordAccess(client, request, { ...who, action: 'login' });
  response.status(200).json({
    token: signSession(employee),
    employee: { id: employee.id, name: employee.name },
    products: await activeProducts(client),
    ...(await dayReport(client, employee))
  });
}

async function registerSale(response, client, employee, body) {
  const clientRef = typeof body.clientRef === 'string' && uuidPattern.test(body.clientRef) ? body.clientRef : null;
  if (!clientRef) {
    sendError(response, 400, 'Atualize a página e tente novamente.');
    return;
  }

  // Reenvio da mesma venda (internet instável): devolve a que já foi gravada.
  const { data: existing, error: existingError } = await client
    .from('sales')
    .select(SALE_COLUMNS)
    .eq('client_ref', clientRef)
    .maybeSingle();
  if (existingError) throw existingError;
  if (existing) {
    if (existing.employee_id !== employee.id) {
      sendError(response, 409, 'Atualize a página e tente novamente.');
      return;
    }
    response.status(200).json({ sale: publicSale(existing), ...(await dayReport(client, employee)) });
    return;
  }

  const products = await loadProducts(client);
  const parsed = parseSaleInput(body, products);
  if (parsed.error) {
    sendError(response, 400, parsed.error);
    return;
  }
  const today = todayInSaoPaulo();
  if (parsed.sale.sale_date > today || parsed.sale.sale_date < addDays(today, -EMPLOYEE_BACKDATE_DAYS)) {
    sendError(response, 400, `A data da venda deve ser de hoje ou dos últimos ${EMPLOYEE_BACKDATE_DAYS} dias.`);
    return;
  }
  if (await closedDay(client, employee.id, parsed.sale.sale_date)) {
    sendError(response, 409, `O dia ${parsed.sale.sale_date.split('-').reverse().join('/')} já foi fechado. Fale com o admin.`);
    return;
  }

  // Venda e itens gravados juntos, numa transação só (função insert_sales do banco). Se o mesmo clientRef
  // chegar de novo no meio do caminho, o banco devolve a venda que já existe.
  const [saved] = await insertSales(client, [{
    sale: { ...parsed.sale, client_ref: clientRef, employee_id: employee.id, seller_name: employee.name },
    items: parsed.items
  }]);
  const { data: inserted, error } = await client.from('sales').select(SALE_COLUMNS).eq('id', saved.id).single();
  if (error) throw error;

  // O backup na planilha não faz parte desta requisição: o banco põe a venda na fila (trigger) e o
  // worker do painel grava na planilha, com nova tentativa se falhar.
  response.status(saved.duplicate ? 200 : 201).json({ sale: publicSale(inserted), ...(await dayReport(client, employee)) });
}

module.exports = async function handler(request, response) {
  baseHeaders(response);
  if (!['GET', 'POST'].includes(request.method)) {
    response.setHeader('Allow', 'GET, POST');
    sendError(response, 405, 'Método não permitido.');
    return;
  }
  if (request.method === 'POST' && !/^application\/json\b/i.test(request.headers['content-type'] || '')) {
    sendError(response, 415, 'Formato de requisição inválido.');
    return;
  }

  try {
    const client = createAdminClient();
    const view = request.query && typeof request.query.view === 'string' ? request.query.view : '';

    if (request.method === 'GET' && view === 'employees') {
      const directory = await employeeDirectory(client);
      const employees = directory
        .filter(entry => entry.shown)
        .map(entry => ({ id: entry.id, name: entry.name }))
        .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
      response.status(200).json({ employees });
      return;
    }

    const body = request.body && typeof request.body === 'object' && !Array.isArray(request.body) ? request.body : {};
    if (request.method === 'POST' && body.action === 'login') {
      await login(request, response, client, body);
      return;
    }

    const employee = await getEmployeeFromSession(request, client);
    if (!employee) {
      sendError(response, 401, 'Sua sessão terminou. Entre novamente com seu PIN.');
      return;
    }

    if (request.method === 'GET' && view === 'products') {
      response.status(200).json({ products: await activeProducts(client) });
      return;
    }
    if (request.method === 'GET' && view === 'me') {
      response.status(200).json({ employee: { id: employee.id, name: employee.name }, products: await activeProducts(client), ...(await dayReport(client, employee)) });
      return;
    }
    if (request.method === 'POST' && body.action === 'sale') {
      await registerSale(response, client, employee, body);
      return;
    }
    throw new PublicError(400, 'Ação inválida.');
  } catch (error) {
    handleFailure(response, error, 'Sales request failed:');
  }
};
