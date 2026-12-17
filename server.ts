import express, { Request, Response, NextFunction } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import fs from 'fs';
import { createClient } from '@libsql/client';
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

const TURSO_DATABASE_URL = process.env.TURSO_DATABASE_URL;
const TURSO_AUTH_TOKEN = process.env.TURSO_AUTH_TOKEN;

// Conexão com o banco (Turso em nuvem ou fallback local file:acervo.db)
const db = createClient({
  url: TURSO_DATABASE_URL || `file:${path.resolve(__dirname, 'acervo.db')}`,
  authToken: TURSO_DATABASE_URL ? TURSO_AUTH_TOKEN : undefined
});

app.use(cors());
app.use(express.json());

// Inicializa tabelas e seed do Coordenador
async function inicializarBanco() {
  await db.execute(`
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

  const countRes = await db.execute('SELECT COUNT(*) as c FROM usuarios');
  const totalUsuarios = Number(countRes.rows[0]?.c ?? 0);

  if (totalUsuarios === 0) {
    const senhaHash = bcrypt.hashSync(ADMIN_PASSWORD, 10);
    await db.execute({
      sql: `
        INSERT INTO usuarios (id, nome, email, senhaHash, instituicao, papel, ativo, criadoEm)
        VALUES (?, ?, ?, ?, ?, ?, 1, ?)
      `,
      args: [
        'usr-coordenador-01',
        'Coordenação GPCM',
        ADMIN_EMAIL.trim().toLowerCase(),
        senhaHash,
        'IFSULDEMINAS Campus Machado / Grupo de Pesquisa em Cultura Material GPCM',
        'Coordenador',
        new Date().toISOString()
      ]
    });
    console.log(`✅ Coordenador inicial criado: ${ADMIN_EMAIL}`);
  }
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
app.get('/api/documentos', async (req: Request, res: Response) => {
  try {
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
    const args: (string | number)[] = [];

    if (nomeEscravizado && typeof nomeEscravizado === 'string' && nomeEscravizado.trim()) {
      condicoes.push('LOWER(nomeEscravizado) LIKE ?');
      args.push(`%${nomeEscravizado.toLowerCase().trim()}%`);
    }
    if (nomeProprietario && typeof nomeProprietario === 'string' && nomeProprietario.trim()) {
      condicoes.push('(LOWER(nomeProprietario) LIKE ? OR LOWER(nomeOutraParte) LIKE ?)');
      const termo = `%${nomeProprietario.toLowerCase().trim()}%`;
      args.push(termo, termo);
    }
    if (tipoDocumento && typeof tipoDocumento === 'string' && tipoDocumento !== 'Todos') {
      condicoes.push('tipoDocumento = ?');
      args.push(tipoDocumento);
    }
    if (localidade && typeof localidade === 'string' && localidade !== 'Todas') {
      condicoes.push('(LOWER(localRegistro) LIKE ? OR LOWER(comarca) LIKE ?)');
      const termoLoc = `%${localidade.toLowerCase().trim()}%`;
      args.push(termoLoc, termoLoc);
    }
    if (anoInicio) {
      const inicio = Number(anoInicio);
      if (!isNaN(inicio)) {
        condicoes.push('ano >= ?');
        args.push(inicio);
      }
    }
    if (anoFim) {
      const fim = Number(anoFim);
      if (!isNaN(fim)) {
        condicoes.push('ano <= ?');
        args.push(fim);
      }
    }
    if (status && typeof status === 'string' && status !== 'Todos') {
      condicoes.push('statusCuradoria = ?');
      args.push(status);
    }

    const where = condicoes.length > 0 ? `WHERE ${condicoes.join(' AND ')}` : '';
    const numPagina = Math.max(1, Number(pagina) || 1);
    const numLimite = Math.max(1, Math.min(100, Number(limite) || 10));
    const offset = (numPagina - 1) * numLimite;

    const totalRes = await db.execute({
      sql: `SELECT COUNT(*) as total FROM documentos ${where}`,
      args
    });
    const total = Number(totalRes.rows[0]?.total ?? 0);
    const totalPaginas = Math.ceil(total / numLimite) || 1;

    const rowsRes = await db.execute({
      sql: `SELECT * FROM documentos ${where} ORDER BY ano DESC, nomeEscravizado ASC LIMIT ? OFFSET ?`,
      args: [...args, numLimite, offset]
    });

    res.json({ total, pagina: numPagina, limite: numLimite, totalPaginas, documentos: rowsRes.rows });
  } catch (err) {
    console.error('Erro em GET /api/documentos:', err);
    res.status(500).json({ error: 'Erro ao consultar documentos no banco de dados.' });
  }
});

app.post('/api/documentos', autenticar, async (req: Request, res: Response) => {
  try {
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

    await db.execute({
      sql: `
        INSERT INTO documentos (
          id, codigoReferencia, tipoDocumento, dataRegistro, ano,
          localRegistro, comarca, cartorioOuParoquia, nomeEscravizado,
          idade, sexo, naturalidade, oficio, estadoSaude, valorReis,
          nomeProprietario, papelProprietario, nomeOutraParte,
          observacoesTranscritas, fonteArquivistica, statusCuradoria,
          pesquisadorResponsavel, criadoEm
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
      args: [
        novoDoc.id,
        novoDoc.codigoReferencia,
        novoDoc.tipoDocumento,
        novoDoc.dataRegistro,
        novoDoc.ano,
        novoDoc.localRegistro,
        novoDoc.comarca,
        novoDoc.cartorioOuParoquia,
        novoDoc.nomeEscravizado,
        novoDoc.idade,
        novoDoc.sexo,
        novoDoc.naturalidade,
        novoDoc.oficio,
        novoDoc.estadoSaude,
        novoDoc.valorReis,
        novoDoc.nomeProprietario,
        novoDoc.papelProprietario,
        novoDoc.nomeOutraParte,
        novoDoc.observacoesTranscritas,
        novoDoc.fonteArquivistica,
        novoDoc.statusCuradoria,
        novoDoc.pesquisadorResponsavel,
        novoDoc.criadoEm
      ]
    });

    res.status(201).json(novoDoc);
  } catch (err) {
    console.error('Erro em POST /api/documentos:', err);
    res.status(500).json({ error: 'Erro ao salvar documento no banco de dados.' });
  }
});

app.patch('/api/documentos/:id/status', autenticar, apenasCoordenador, async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { status } = req.body;

    const existente = await db.execute({
      sql: 'SELECT id FROM documentos WHERE id = ?',
      args: [String(id)]
    });
    if (existente.rows.length === 0) {
      res.status(404).json({ error: 'Documento histórico não encontrado.' });
      return;
    }

    await db.execute({
      sql: 'UPDATE documentos SET statusCuradoria = ?, atualizadoEm = ? WHERE id = ?',
      args: [String(status), new Date().toISOString(), String(id)]
    });

    const atualizado = await db.execute({
      sql: 'SELECT * FROM documentos WHERE id = ?',
      args: [String(id)]
    });

    res.json(atualizado.rows[0]);
  } catch (err) {
    console.error('Erro em PATCH /api/documentos/:id/status:', err);
    res.status(500).json({ error: 'Erro ao atualizar status do documento.' });
  }
});

// ---------- AUTH ----------
app.post('/api/auth/login', async (req: Request, res: Response) => {
  try {
    const { email, senha } = req.body;
    if (!email || !senha) {
      res.status(400).json({ error: 'E-mail institucional e senha são obrigatórios.' });
      return;
    }

    const userRes = await db.execute({
      sql: 'SELECT * FROM usuarios WHERE LOWER(email) = ? AND ativo = 1',
      args: [String(email).trim().toLowerCase()]
    });

    const usuario = userRes.rows[0] as unknown as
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
  } catch (err) {
    console.error('Erro em POST /api/auth/login:', err);
    res.status(500).json({ error: 'Erro interno ao realizar login.' });
  }
});

// ---------- GESTÃO DE PESQUISADORES (EXCLUSIVO COORDENADOR) ----------
app.get('/api/usuarios', autenticar, apenasCoordenador, async (_req: Request, res: Response) => {
  try {
    const userRes = await db.execute(
      'SELECT id, nome, email, instituicao, papel, ativo, criadoEm FROM usuarios ORDER BY criadoEm DESC'
    );
    res.json(userRes.rows);
  } catch (err) {
    console.error('Erro em GET /api/usuarios:', err);
    res.status(500).json({ error: 'Erro ao listar usuários.' });
  }
});

app.post('/api/usuarios', autenticar, apenasCoordenador, async (req: Request, res: Response) => {
  try {
    const { nome, email, senha, instituicao, papel = 'Pesquisador' } = req.body;
    if (!nome || !email || !senha) {
      res.status(400).json({ error: 'Nome, e-mail e senha são obrigatórios.' });
      return;
    }
    const emailNorm = String(email).trim().toLowerCase();
    const existeRes = await db.execute({
      sql: 'SELECT id FROM usuarios WHERE LOWER(email) = ?',
      args: [emailNorm]
    });
    if (existeRes.rows.length > 0) {
      res.status(409).json({ error: 'Já existe um usuário cadastrado com este e-mail.' });
      return;
    }

    const id = `usr-${Date.now()}`;
    const senhaHash = bcrypt.hashSync(String(senha), 10);
    const criadoEm = new Date().toISOString();
    const instFinal = instituicao || 'IFSULDEMINAS Campus Machado / Grupo de Pesquisa em Cultura Material GPCM';
    const papelFinal = papel === 'Coordenador' ? 'Coordenador' : 'Pesquisador';

    await db.execute({
      sql: `
        INSERT INTO usuarios (id, nome, email, senhaHash, instituicao, papel, ativo, criadoEm)
        VALUES (?, ?, ?, ?, ?, ?, 1, ?)
      `,
      args: [id, String(nome).trim(), emailNorm, senhaHash, instFinal, papelFinal, criadoEm]
    });

    res.status(201).json({ id, nome, email: emailNorm, instituicao: instFinal, papel: papelFinal, ativo: 1, criadoEm });
  } catch (err) {
    console.error('Erro em POST /api/usuarios:', err);
    res.status(500).json({ error: 'Erro ao cadastrar pesquisador.' });
  }
});

app.delete('/api/usuarios/:id', autenticar, apenasCoordenador, async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    if (req.usuario?.id === id) {
      res.status(400).json({ error: 'O coordenador não pode remover a própria conta.' });
      return;
    }
    const result = await db.execute({
      sql: 'DELETE FROM usuarios WHERE id = ?',
      args: [String(id)]
    });
    if (result.rowsAffected === 0) {
      res.status(404).json({ error: 'Usuário não encontrado.' });
      return;
    }
    res.json({ ok: true });
  } catch (err) {
    console.error('Erro em DELETE /api/usuarios/:id:', err);
    res.status(500).json({ error: 'Erro ao remover usuário.' });
  }
});

// ---------- ESTATÍSTICAS ----------
app.get('/api/estatisticas', async (_req: Request, res: Response) => {
  try {
    const totalRes = await db.execute('SELECT COUNT(*) as c FROM documentos');
    const porTipoRes = await db.execute('SELECT tipoDocumento, COUNT(*) as c FROM documentos GROUP BY tipoDocumento');
    const periodoRes = await db.execute('SELECT MIN(ano) as minAno, MAX(ano) as maxAno FROM documentos WHERE ano > 0');
    const comarcasRes = await db.execute(
      "SELECT DISTINCT comarca FROM documentos WHERE comarca IS NOT NULL AND comarca != '' ORDER BY comarca ASC"
    );

    const total = Number(totalRes.rows[0]?.c ?? 0);
    const mapTipo = new Map(
      porTipoRes.rows.map((t) => [String(t.tipoDocumento), Number(t.c ?? 0)])
    );
    const minAno = Number(periodoRes.rows[0]?.minAno ?? 1835);
    const maxAno = Number(periodoRes.rows[0]?.maxAno ?? 1888);

    res.json({
      totalDocumentos: total,
      inventarios: mapTipo.get('Inventário Post-Mortem') || 0,
      escrituras: mapTipo.get('Escritura de Compra e Venda') || 0,
      alforrias: mapTipo.get('Carta de Alforria') || 0,
      paroquiais: mapTipo.get('Registro Paroquial') || 0,
      periodoInicial: minAno || 1835,
      periodoFinal: maxAno || 1888,
      comarcasPrincipais: comarcasRes.rows.map((c) => String(c.comarca))
    });
  } catch (err) {
    console.error('Erro em GET /api/estatisticas:', err);
    res.status(500).json({ error: 'Erro ao calcular estatísticas.' });
  }
});

async function startServer() {
  await inicializarBanco();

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
    const origem = TURSO_DATABASE_URL ? 'Turso (nuvem)' : 'SQLite local (acervo.db)';
    console.log(`Servidor Memória da Escravidão no Brasil ativo na porta ${PORT} (${origem})`);
  });
}

startServer().catch((err) => {
  console.error('Falha ao iniciar o servidor:', err);
  process.exit(1);
});