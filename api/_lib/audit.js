// Registro das entradas no app de vendas (tabela audit_log do painel, area 'access'; só o administrador vê).
// Eventos: login (acertou o PIN), login_failed (errou o PIN), locked (o erro bloqueou o acesso) e
// login_blocked (tentou entrar durante o bloqueio ou com acesso desativado).
// Uma falha ao gravar nunca impede a entrada do funcionário: fica só no log do servidor.
async function recordAccess(client, request, event) {
  try {
    const forwarded = String((request.headers && request.headers['x-forwarded-for']) || '').split(',')[0].trim();
    const row = {
      area: 'access',
      entity_type: 'login',
      entity_id: String(event.employeeId),
      action: event.action,
      person_id: event.personId ? String(event.personId) : null,
      label: String(event.name || '').slice(0, 200),
      meta: {
        ip: forwarded.slice(0, 64) || null,
        user_agent: String((request.headers && request.headers['user-agent']) || '').slice(0, 200) || null,
        ...(event.meta || {})
      }
    };
    const { error } = await client.from('audit_log').insert(row);
    if (error) console.error('Access audit write failed:', error.code, error.message);
  } catch (error) {
    console.error('Access audit write failed:', error && error.message);
  }
}

module.exports = { recordAccess };
