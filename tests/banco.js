// Banco PostgreSQL descartável para os testes: nasce numa pasta temporária, sem rede, e some no fim.
// Aplica as migrações de verdade deste repositório. O mínimo do Supabase (papéis, auth, storage) é imitado aqui.
const { execFileSync, execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function pastaPostgres() {
  const base = '/usr/lib/postgresql';
  const v = fs.existsSync(base) ? fs.readdirSync(base).filter(x => fs.existsSync(`${base}/${x}/bin/initdb`)).sort((a, b) => b - a)[0] : null;
  return v && `${base}/${v}/bin`;
}
const BASE_SUPABASE = `
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create schema auth; create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('teste.usuario', true), '')::uuid $$;
grant usage on schema auth, public to anon, authenticated, service_role;
create schema storage;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid primary key, bucket_id text);
create publication supabase_realtime;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;`;

const lit = v => v == null ? 'null' : `'${String(typeof v === 'object' ? JSON.stringify(v) : v).replace(/'/g, "''")}'`;

function sobeBanco() {
  const bin = pastaPostgres();
  if (!bin) return null;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acai-banco-'));
  const root = process.getuid() === 0;
  if (root) execFileSync('chown', ['postgres', dir]);
  const como = (cmd, args) => root ? ['runuser', ['-u', 'postgres', '--', cmd, ...args]] : [cmd, args];
  const roda = (cmd, args, o = {}) => execFileSync(...como(cmd, args), { cwd: '/', stdio: ['pipe', 'pipe', 'pipe'], ...o });
  roda(`${bin}/initdb`, ['-D', `${dir}/d`, '-A', 'trust', '-U', 'postgres', '-E', 'UTF8', '--no-sync']);
  roda(`${bin}/pg_ctl`, ['-D', `${dir}/d`, '-w', '-l', `${dir}/log`, '-o', `-c listen_addresses= -k ${dir} -c fsync=off`, 'start'], { stdio: 'ignore' });
  process.on('exit', () => { try { roda(`${bin}/pg_ctl`, ['-D', `${dir}/d`, '-m', 'immediate', 'stop'], { stdio: 'ignore' }); } catch (e) {} fs.rmSync(dir, { recursive: true, force: true }); });
  const ARGS = ['-h', dir, '-U', 'postgres', '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose'];
  roda(`${bin}/psql`, ARGS, { input: BASE_SUPABASE });
  const migracoes = path.join(__dirname, '..', 'supabase', 'migrations');
  for (const f of fs.readdirSync(migracoes).sort()) roda(`${bin}/psql`, ARGS, { input: fs.readFileSync(path.join(migracoes, f), 'utf8') });

  // Roda um comando com o papel pedido e devolve no formato da biblioteca do Supabase
  function sql(texto, { papel = 'service_role', usuario = '' } = {}) {
    return new Promise(ok => {
      const antes = papel === 'postgres' ? '' : `set role ${papel}; set teste.usuario = ${lit(usuario)};`;
      const [c, a] = como(`${bin}/psql`, ARGS);
      const f = execFile(c, a, { cwd: '/' }, (erro, saida, falha) => {
        const m = falha.match(/ERROR:\s+(\w{5}): (.*)/);
        if (erro) return ok({ data: null, error: Object.assign(new Error(m ? m[2] : falha), { code: m?.[1] }) });
        ok({ data: saida.trim() ? JSON.parse(saida) : null, error: null });
      });
      f.stdin.end(antes + texto);
    });
  }
  // Imita só o pedaço da biblioteca do Supabase que o server.js usa, com consultas de verdade no banco
  function cliente(quem) {
    const tabela = nome => {
      const q = { acao: 'ler', onde: [], ordem: '' };
      const cols = () => Object.keys(q.dado).filter(k => q.dado[k] !== undefined).join(',');
      const linha = () => `select ${cols()} from jsonb_populate_record(null::${nome}, ${lit(JSON.stringify(q.dado))}::jsonb)`;
      const api = {
        select() { return api; }, order(c) { q.ordem = ` order by ${c}`; return api; },
        eq(c, v) { q.onde.push(`${c} = ${lit(v)}`); return api; }, lt(c, v) { q.onde.push(`${c} < ${lit(v)}`); return api; }, is(c) { q.onde.push(`${c} is null`); return api; },
        insert(d) { q.acao = 'inserir'; q.dado = d; return api; }, update(d) { q.acao = 'mudar'; q.dado = d; return api; },
        single() { q.um = true; return api; }, maybeSingle() { q.um = true; return api; },
        async executa() {
          const onde = q.onde.length ? ' where ' + q.onde.join(' and ') : '';
          const base = q.acao === 'inserir' ? `insert into ${nome} (${cols()}) ${linha()} returning *`
            : q.acao === 'mudar' ? `update ${nome} set (${cols()}) = (${linha()})${onde} returning *` : `select * from ${nome}${onde}${q.ordem}`;
          const r = await sql(`with x as (${base}) select coalesce(json_agg(x), '[]') from x;`, quem);
          return r.error ? r : { data: q.um ? r.data[0] || null : r.data, error: null };
        },
        then(ok, erro) { return api.executa().then(ok, erro); },
      };
      return api;
    };
    return { from: tabela, rpc: (f, p) => sql(`select to_json(${f}(${Object.entries(p).map(([k, v]) => `${k} => ${lit(v)}`).join(', ')}));`, quem) };
  }
  return { sql, cliente };
}
module.exports = { sobeBanco };
