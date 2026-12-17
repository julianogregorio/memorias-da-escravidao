import express, { Request, Response, NextFunction } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import fs from 'fs';
import Database from 'better-sqlite3';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import cors from 'cors';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret-trocar-em-producao';
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@ifsuldeminas.edu.br';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin123';

app.use(cors());
app.use(express.json());

// Conexão com o banco SQLite
const dbPath = path.resolve(__dirname, 'acervo.db');
const db = new Database(dbPath);
db.pragma('journal_mode = WAL');

// Cria tabela de usuários se não existir
db.exec(`
  CREATE TABLE IF NOT EXISTS usuarios (
    id TEXT PRIMARY KEY,
    nome TEXT NOT NULL,
    email TEXT UNIQUE NOT NULL,
    senhaHash TEXT NOT NULL,
    instituicao TEXT DEFAULT 'IFSULDEMINAS Campus Machado / Grupo de Pesquisa em Cultura Material GPCM',
    papel TEXT CHECK(papel IN ('Coordenador', 'Pesquisador')) NOT NULL DEFAULT 'Pesquisador',
    ativo INTEGER NOT NULL DEFAULT 1,
    criadoEm TEXT NOT NULL
  );
`);

// Seed automático do Coordenador no primeiro boot
const totalUsuarios = (db.prepare('SELECT COUNT(*) as c FROM usuarios').get() as { c: number }).c;
if (totalUsuarios === 0) {
  const senhaHash = bcrypt.hashSync(ADMIN_PASSWORD, 10);
  db.prepare(`
    INSERT INTO usuarios (id, nome, email, senhaHash, instituicao, papel, ativo, criadoEm)
    VALUES (?, ?, ?, ?, ?, ?, 1, ?)
  `).run(
    'usr-coordenador-01',
    'Coordenação GPCM',
    ADMIN_EMAIL.trim().toLowerCase(),
    senhaHash,
    'IFSULDEMINAS Campus Machado / Grupo de Pesquisa em Cultura Material GPCM',
    'Coordenador',
    new Date().toISOString()
  );
  console.log(`✅ Coordenador inicial criado: ${ADMIN_EMAIL}`);
}

interface AuthRequest extends Request {
  usuario?: { id: string; email: string; papel: 'Coordenador' | 'Pesquisador' };
}

function autenticar(req: AuthRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Autorização necessária. Forneça o token.' });
    return;
  }
  try {
    const decoded = jwt.verify(authHeader.slice(7), JWT_SECRET) as {
      id: string;
      email: string;
      papel: 'Coordenador' | 'Pesquisador';
    };
    req.usuario = decoded;
    next();
  } catch {
    res.status(401).json({ error: 'Token inválido ou expirado.' });
  }
}

function apenasCoordenador(req: AuthRequest, res: Response, next: NextFunction) {
  if (!req.usuario || req.usuario.papel !== 'Coordenador') {
    res.status(403).json({ error: 'Acesso restrito ao Coordenador do projeto.' });
    return;
  }
  next();
}

// ---------- DOCUMENTOS ----------
app.get('/api/documentos', (req: Request, res: Response) => {
  const {
    nomeEscravizado,
    nomeProprietario,
    anoInicio,
    anoFim,
    tipoDocumento,
    localidade,
    status,
    pagina = '1',
    limite = '10'
  } = req.query;

  const condicoes: string[] = [];
  const params: Record<string, string | number> = {};

  if (nomeEscravizado && typeof nomeEscravizado === 'string' && nomeEscravizado.trim()) {
    condicoes.push('LOWER(nomeEscravizado) LIKE @nomeEscravizado');
    params.nomeEscravizado = `%${nomeEscravizado.toLowerCase().trim()}%`;
  }
  if (nomeProprietario && typeof nomeProprietario === 'string' && nomeProprietario.trim()) {
    condicoes.push('(LOWER(nomeProprietario) LIKE @nomeProprietario OR LOWER(nomeOutraParte) LIKE @nomeProprietario)');
    params.nomeProprietario = `%${nomeProprietario.toLowerCase().trim()}%`;
  }
  if (tipoDocumento && typeof tipoDocumento === 'string' && tipoDocumento !== 'Todos') {
    condicoes.push('tipoDocumento = @tipoDocumento');
    params.tipoDocumento = tipoDocumento;
  }
  if (localidade && typeof localidade === 'string' && localidade !== 'Todas') {
    condicoes.push('(LOWER(localRegistro) LIKE @localidade OR LOWER(comarca) LIKE @localidade)');
    params.localidade = `%${localidade.toLowerCase().trim()}%`;
  }
  if (anoInicio) {
    const inicio = Number(anoInicio);
    if (!isNaN(inicio)) {
      condicoes.push('ano >= @anoInicio');
      params.anoInicio = inicio;
    }
  }
  if (anoFim) {
    const fim = Number(anoFim);
    if (!isNaN(fim)) {
      condicoes.push('ano <= @anoFim');
      params.anoFim = fim;
    }
  }
  if (status && typeof status === 'string' && status !== 'Todos') {
    condicoes.push('statusCuradoria = @status');
    params.status = status;
  }

  const where = condicoes.length > 0 ? `WHERE ${condicoes.join(' AND ')}` : '';
  const numPagina = Math.max(1, Number(pagina) || 1);
  const numLimite = Math.max(1, Math.min(100, Number(limite) || 10));
  const offset = (numPagina - 1) * numLimite;

  const total = (db.prepare(`SELECT COUNT(*) as total FROM documentos ${where}`).get(params) as { total: number }).total;
  const totalPaginas = Math.ceil(total / numLimite) || 1;
  const rows = db
    .prepare(`SELECT * FROM documentos ${where} ORDER BY ano DESC, nomeEscravizado ASC LIMIT @limite OFFSET @offset`)
    .all({ ...params, limite: numLimite, offset });

  res.json({ total, pagina: numPagina, limite: numLimite, totalPaginas, documentos: rows });
});

app.post('/api/documentos', autenticar, (req: Request, res: Response) => {
  const payload = req.body;
  if (!payload.nomeEscravizado || !payload.tipoDocumento || !payload.nomeProprietario) {
    res.status(400).json({ error: 'Campos obrigatórios ausentes: nome do escravizado, tipo de documento e proprietário.' });
    return;
  }

  const novoDoc = {
    id: `doc-${Date.now()}`,
    codigoReferencia: payload.codigoReferencia || `MCH-DOC-${new Date().getFullYear()}-${Math.floor(100 + Math.random() * 900)}`,
    tipoDocumento: payload.tipoDocumento,
    dataRegistro: payload.dataRegistro || new Date().toISOString().split('T')[0],
    ano: Number(payload.ano) || new Date().getFullYear(),
    localRegistro: payload.localRegistro || 'Machado (MG)',
    comarca: payload.comarca || 'Machado (MG)',
    cartorioOuParoquia: payload.cartorioOuParoquia || 'Ofício de Notas de Machado',
    nomeEscravizado: payload.nomeEscravizado,
    idade: payload.idade ? Number(payload.idade) : null,
    sexo: payload.sexo || 'Não especificado',
    naturalidade: payload.naturalidade || 'Não declarada',
    oficio: payload.oficio || 'Não informado',
    estadoSaude: payload.estadoSaude || 'Não declarado',
    valorReis: payload.valorReis || 'Não informado',
    nomeProprietario: payload.nomeProprietario,
    papelProprietario: payload.papelProprietario || 'Proprietário',
    nomeOutraParte: payload.nomeOutraParte || '',
    observacoesTranscritas: payload.observacoesTranscritas || '',
    fonteArquivistica: payload.fonteArquivistica || 'Arquivo Histórico Municipal de Machado',
    statusCuradoria: 'Pendente',
    pesquisadorResponsavel: payload.pesquisadorResponsavel || 'Pesquisador IFSULDEMINAS',
    criadoEm: new Date().toISOString()
  };

  db.prepare(`
    INSERT INTO documentos (
      id, codigoReferencia, tipoDocumento, dataRegistro, ano,
      localRegistro, comarca, cartorioOuParoquia, nomeEscravizado,
      idade, sexo, naturalidade, oficio, estadoSaude, valorReis,
      nomeProprietario, papelProprietario, nomeOutraParte,
      observacoesTranscritas, fonteArquivistica, statusCuradoria,
      pesquisadorResponsavel, criadoEm
    ) VALUES (
      @id, @codigoReferencia, @tipoDocumento, @dataRegistro, @ano,
      @localRegistro, @comarca, @cartorioOuParoquia, @nomeEscravizado,
      @idade, @sexo, @naturalidade, @oficio, @estadoSaude, @valorReis,
      @nomeProprietario, @papelProprietario, @nomeOutraParte,
      @observacoesTranscritas, @fonteArquivistica, @statusCuradoria,
      @pesquisadorResponsavel, @criadoEm
    )
  `).run(novoDoc);

  res.status(201).json(novoDoc);
});

app.patch('/api/documentos/:id/status', autenticar, apenasCoordenador, (req: Request, res: Response) => {
  const { id } = req.params;
  const { status } = req.body;
  const existente = db.prepare('SELECT id FROM documentos WHERE id = ?').get(id);
  if (!existente) {
    res.status(404).json({ error: 'Documento histórico não encontrado.' });
    return;
  }
  db.prepare('UPDATE documentos SET statusCuradoria = ?, atualizadoEm = ? WHERE id = ?').run(
    status,
    new Date().toISOString(),
    id
  );
  res.json(db.prepare('SELECT * FROM documentos WHERE id = ?').get(id));
});

// ---------- AUTH ----------
app.post('/api/auth/login', (req: Request, res: Response) => {
  const { email, senha } = req.body;
  if (!email || !senha) {
    res.status(400).json({ error: 'E-mail institucional e senha são obrigatórios.' });
    return;
  }

  const usuario = db
    .prepare('SELECT * FROM usuarios WHERE LOWER(email) = ? AND ativo = 1')
    .get(String(email).trim().toLowerCase()) as
    | { id: string; nome: string; email: string; senhaHash: string; instituicao: string; papel: 'Coordenador' | 'Pesquisador' }
    | undefined;

  if (!usuario || !bcrypt.compareSync(String(senha), usuario.senhaHash)) {
    res.status(401).json({ error: 'Credenciais inválidas.' });
    return;
  }

  const token = jwt.sign(
    { id: usuario.id, email: usuario.email, papel: usuario.papel },
    JWT_SECRET,
    { expiresIn: '8h' }
  );

  res.json({
    id: usuario.id,
    nome: usuario.nome,
    email: usuario.email,
    instituicao: usuario.instituicao,
    papel: usuario.papel,
    token
  });
});

// ---------- GESTÃO DE PESQUISADORES (EXCLUSIVO COORDENADOR) ----------
app.get('/api/usuarios', autenticar, apenasCoordenador, (_req: Request, res: Response) => {
  const usuarios = db
    .prepare('SELECT id, nome, email, instituicao, papel, ativo, criadoEm FROM usuarios ORDER BY criadoEm DESC')
    .all();
  res.json(usuarios);
});

app.post('/api/usuarios', autenticar, apenasCoordenador, (req: Request, res: Response) => {
  const { nome, email, senha, instituicao, papel = 'Pesquisador' } = req.body;
  if (!nome || !email || !senha) {
    res.status(400).json({ error: 'Nome, e-mail e senha são obrigatórios.' });
    return;
  }
  const emailNorm = String(email).trim().toLowerCase();
  const existe = db.prepare('SELECT id FROM usuarios WHERE LOWER(email) = ?').get(emailNorm);
  if (existe) {
    res.status(409).json({ error: 'Já existe um usuário cadastrado com este e-mail.' });
    return;
  }

  const id = `usr-${Date.now()}`;
  const senhaHash = bcrypt.hashSync(String(senha), 10);
  const criadoEm = new Date().toISOString();
  const instFinal = instituicao || 'IFSULDEMINAS Campus Machado / Grupo de Pesquisa em Cultura Material GPCM';
  const papelFinal = papel === 'Coordenador' ? 'Coordenador' : 'Pesquisador';

  db.prepare(`
    INSERT INTO usuarios (id, nome, email, senhaHash, instituicao, papel, ativo, criadoEm)
    VALUES (?, ?, ?, ?, ?, ?, 1, ?)
  `).run(id, String(nome).trim(), emailNorm, senhaHash, instFinal, papelFinal, criadoEm);

  res.status(201).json({ id, nome, email: emailNorm, instituicao: instFinal, papel: papelFinal, ativo: 1, criadoEm });
});

app.delete('/api/usuarios/:id', autenticar, apenasCoordenador, (req: AuthRequest, res: Response) => {
  const { id } = req.params;
  if (req.usuario?.id === id) {
    res.status(400).json({ error: 'O coordenador não pode remover a própria conta.' });
    return;
  }
  const result = db.prepare('DELETE FROM usuarios WHERE id = ?').run(id);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Usuário não encontrado.' });
    return;
  }
  res.json({ ok: true });
});

// ---------- ESTATÍSTICAS ----------
app.get('/api/estatisticas', (_req: Request, res: Response) => {
  const total = (db.prepare('SELECT COUNT(*) as c FROM documentos').get() as { c: number }).c;
  const porTipo = db
    .prepare('SELECT tipoDocumento, COUNT(*) as c FROM documentos GROUP BY tipoDocumento')
    .all() as { tipoDocumento: string; c: number }[];
  const periodo = db
    .prepare('SELECT MIN(ano) as minAno, MAX(ano) as maxAno FROM documentos WHERE ano > 0')
    .get() as { minAno: number; maxAno: number };
  const comarcas = db
    .prepare("SELECT DISTINCT comarca FROM documentos WHERE comarca IS NOT NULL AND comarca != '' ORDER BY comarca ASC")
    .all() as { comarca: string }[];

  const mapTipo = new Map(porTipo.map(t => [t.tipoDocumento, t.c]));

  res.json({
    totalDocumentos: total,
    inventarios: mapTipo.get('Inventário Post-Mortem') || 0,
    escrituras: mapTipo.get('Escritura de Compra e Venda') || 0,
    alforrias: mapTipo.get('Carta de Alforria') || 0,
    paroquiais: mapTipo.get('Registro Paroquial') || 0,
    periodoInicial: periodo?.minAno || 1835,
    periodoFinal: periodo?.maxAno || 1888,
    comarcasPrincipais: comarcas.map(c => c.comarca)
  });
});

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa'
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get('*', (_req: Request, res: Response) => {
        res.sendFile(path.resolve(distPath, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Servidor Memória da Escravidão no Brasil ativo na porta ${PORT} (SQLite: ${dbPath})`);
  });
}

startServer();