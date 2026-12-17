import XLSX from 'xlsx';
import Database from 'better-sqlite3';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const acervoDir = path.join(rootDir, 'public', 'acervo');
const dbPath = path.join(rootDir, 'acervo.db');

const db = new Database(dbPath);
db.pragma('journal_mode = WAL');

db.exec(`
  DROP TABLE IF EXISTS documentos;
  CREATE TABLE documentos (
    id TEXT PRIMARY KEY,
    codigoReferencia TEXT NOT NULL,
    tipoDocumento TEXT NOT NULL,
    dataRegistro TEXT,
    ano INTEGER,
    localRegistro TEXT,
    comarca TEXT,
    cartorioOuParoquia TEXT,
    nomeEscravizado TEXT NOT NULL,
    idade INTEGER,
    sexo TEXT,
    naturalidade TEXT,
    oficio TEXT,
    estadoSaude TEXT,
    valorReis TEXT,
    nomeProprietario TEXT,
    papelProprietario TEXT,
    nomeOutraParte TEXT,
    observacoesTranscritas TEXT,
    fonteArquivistica TEXT,
    statusCuradoria TEXT DEFAULT 'Aprovado',
    pesquisadorResponsavel TEXT,
    criadoEm TEXT,
    atualizadoEm TEXT
  );
  CREATE INDEX idx_doc_nome ON documentos(nomeEscravizado);
  CREATE INDEX idx_doc_proprietario ON documentos(nomeProprietario);
  CREATE INDEX idx_doc_ano ON documentos(ano);
  CREATE INDEX idx_doc_tipo ON documentos(tipoDocumento);
  CREATE INDEX idx_doc_comarca ON documentos(comarca);
`);

const insert = db.prepare(`
  INSERT OR REPLACE INTO documentos (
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
`);

const limpar = (v: unknown): string => {
  if (v === undefined || v === null) return '';
  const s = String(v).trim();
  return s.toUpperCase() === 'X' ? '' : s;
};

const formatarData = (ano: unknown, mes: unknown, dia: unknown): string => {
  const a = Number(ano) || 0;
  if (!a) return '';
  const m = String(mes || '01').padStart(2, '0').slice(0, 2);
  const d = String(dia || '01').padStart(2, '0').slice(0, 2);
  const mesNum = Number(m) ? m : '01';
  const diaNum = Number(d) ? d : '01';
  return `${a}-${mesNum}-${diaNum}`;
};

const now = new Date().toISOString();
let totalImportados = 0;

const importarTudo = db.transaction(() => {
  // 1. PARAISÓPOLIS (inventarios_paraisopolis.xlsx)
  const wbPar = XLSX.readFile(path.join(acervoDir, 'inventarios_paraisopolis.xlsx'));
  const parInv = XLSX.utils.sheet_to_json<Record<string, unknown>>(wbPar.Sheets['identificacao'], { defval: '' });
  const parEsc = XLSX.utils.sheet_to_json<Record<string, unknown>>(wbPar.Sheets['escravizados'], { defval: '' });

  const mapPar = new Map<string, Record<string, unknown>>();
  parInv.forEach((row) => mapPar.set(String(row['N'] ?? '').trim(), row));

  parEsc.forEach((esc, idx) => {
    const idInv = String(esc['id_inventariado'] ?? '').trim();
    const inv = mapPar.get(idInv) || {};
    const ano = Number(inv['ANO']) || 0;
    const nomeInv = [limpar(inv['NOME INVENTARIADO']), limpar(inv['SOBRENOME_1'])].filter(Boolean).join(' ');
    const nomeInvte = [limpar(inv['NOME INVENTARIANTE']), limpar(inv['SOBRENOME'])].filter(Boolean).join(' ');
    const idade = Number(esc['IDADE']);

    insert.run({
      id: `par-${esc['id'] || idx + 1}`,
      codigoReferencia: `PAR-INV-${ano || 'SD'}-${idInv || idx + 1}`,
      tipoDocumento: 'Inventário Post-Mortem',
      dataRegistro: formatarData(ano, inv['MÊS'], inv['DIA']),
      ano,
      localRegistro: 'Paraisópolis (MG)',
      comarca: 'Paraisópolis (MG)',
      cartorioOuParoquia: limpar(inv['LOCALIZAÇÃO']) || 'Acervo Paraisópolis',
      nomeEscravizado: limpar(esc['NOME']) || 'Não identificado',
      idade: !isNaN(idade) && idade > 0 ? idade : null,
      sexo: limpar(esc['SEXO']) === 'H' ? 'Masculino' : limpar(esc['SEXO']) === 'M' ? 'Feminino' : limpar(esc['SEXO']) || 'Não especificado',
      naturalidade: limpar(esc['ORIGEM']) || 'Não declarada',
      oficio: limpar(esc['OCUPAÇÃO']) || 'Não informado',
      estadoSaude: limpar(esc['DESCRIÇÃO']) || 'Não declarado',
      valorReis: limpar(esc['VALOR']) || 'Não informado',
      nomeProprietario: nomeInv || 'Não informado',
      papelProprietario: 'Inventariado',
      nomeOutraParte: nomeInvte ? `${nomeInvte} (Inventariante)` : '',
      observacoesTranscritas: [limpar(esc['PARENTESCO']), limpar(esc['DESTINO'])].filter(Boolean).join(' | '),
      fonteArquivistica: limpar(inv['LOCALIZAÇÃO']) || 'Museu Histórico Municipal Tuany Toledo',
      statusCuradoria: 'Aprovado',
      pesquisadorResponsavel: 'Acervo GPCM / IFSULDEMINAS',
      criadoEm: now
    });
    totalImportados++;
  });

  // 2. POUSO ALEGRE (inventarios_pouso_alegre.xlsx)
  const wbPA = XLSX.readFile(path.join(acervoDir, 'inventarios_pouso_alegre.xlsx'));
  const paInv = XLSX.utils.sheet_to_json<Record<string, unknown>>(wbPA.Sheets['identificacao'], { defval: '' });
  const paEsc = XLSX.utils.sheet_to_json<Record<string, unknown>>(wbPA.Sheets['escravizados'], { defval: '' });

  const mapPA = new Map<string, Record<string, unknown>>();
  paInv.forEach((row) => mapPA.set(String(row['id'] ?? '').trim(), row));

  paEsc.forEach((esc, idx) => {
    const idInv = String(esc['idInventariado'] ?? '').trim();
    const inv = mapPA.get(idInv) || {};
    const ano = Number(esc['anoAvaliacao'] || inv['anoAbertura']) || 0;
    const nomeInv = [limpar(inv['nomeInventariado']), limpar(inv['sobrenomeInventariado'])].filter(Boolean).join(' ');
    const nomeInvte = [limpar(inv['nomeInventariante']), limpar(inv['sobrenomeInventariante'])].filter(Boolean).join(' ');
    const idade = Number(esc['idadeEscravizado']);

    insert.run({
      id: `pa-${esc['id'] || idx + 1}`,
      codigoReferencia: `PA-INV-${ano || 'SD'}-${idInv || idx + 1}`,
      tipoDocumento: 'Inventário Post-Mortem',
      dataRegistro: formatarData(ano, inv['mesAbertura'], inv['diaAbertura']),
      ano,
      localRegistro: limpar(inv['cidade']) || 'Pouso Alegre (MG)',
      comarca: limpar(inv['comarca']) || 'Pouso Alegre (MG)',
      cartorioOuParoquia: limpar(inv['arquivo']) || 'MHMTT',
      nomeEscravizado: limpar(esc['nomeEscravizado']) || 'Não identificado',
      idade: !isNaN(idade) && idade > 0 ? idade : null,
      sexo: limpar(esc['sexoEscravizado']) || 'Não especificado',
      naturalidade: limpar(esc['origemEscravizado']) || limpar(esc['corEscravizado']) || 'Não declarada',
      oficio: limpar(esc['ocupacaoEscravizado']) || 'Não informado',
      estadoSaude: limpar(esc['avariaEscravizado']) || 'Não declarado',
      valorReis: limpar(esc['vlr']) || 'Não informado',
      nomeProprietario: nomeInv || 'Não informado',
      papelProprietario: 'Inventariado',
      nomeOutraParte: nomeInvte ? `${nomeInvte} (Inventariante)` : '',
      observacoesTranscritas: limpar(esc['observacoes']),
      fonteArquivistica: limpar(inv['arquivo']) || 'Acervo Pouso Alegre (MHMTT)',
      statusCuradoria: 'Aprovado',
      pesquisadorResponsavel: 'Acervo GPCM / IFSULDEMINAS',
      criadoEm: now
    });
    totalImportados++;
  });

  // 3. MACHADO (transacao-escravos-machado.xlsx)
  const wbMch = XLSX.readFile(path.join(acervoDir, 'transacao-escravos-machado.xlsx'));
  const mchAss = XLSX.utils.sheet_to_json<Record<string, unknown>>(wbMch.Sheets['assentos'], { defval: '' });
  const mchEsc = XLSX.utils.sheet_to_json<Record<string, unknown>>(wbMch.Sheets['escravizados'], { defval: '' });

  const mapMch = new Map<string, Record<string, unknown>>();
  mchAss.forEach((row) => mapMch.set(String(row['id'] ?? '').trim(), row));

  mchEsc.forEach((esc, idx) => {
    const idAss = String(esc['idAssento'] ?? '').trim();
    const ass = mapMch.get(idAss) || {};
    const ano = Number(ass['ano']) || 0;
    const idade = Number(esc['idadeEscravizado']);

    insert.run({
      id: `mch-${esc['id'] || idx + 1}`,
      codigoReferencia: `MCH-CV-${ano || 'SD'}-${idAss || idx + 1}`,
      tipoDocumento: 'Escritura de Compra e Venda',
      dataRegistro: formatarData(ano, ass['mês'], ass['dia']),
      ano,
      localRegistro: limpar(ass['local']) || 'Machado (MG)',
      comarca: 'Machado (MG)',
      cartorioOuParoquia: limpar(ass['documento']) || 'Cartório em Machado',
      nomeEscravizado: limpar(esc['nomeEscravizado']) || 'Não identificado',
      idade: !isNaN(idade) && idade > 0 ? idade : null,
      sexo: limpar(esc['genero']) || 'Não especificado',
      naturalidade: [limpar(esc['origem']), limpar(esc['cor']), limpar(esc['etnonimo'])].filter(Boolean).join(' / ') || 'Não declarada',
      oficio: limpar(esc['ocupacao']) || 'Não informado',
      estadoSaude: limpar(esc['estadoMatrimonial']) || 'Não declarado',
      valorReis: limpar(esc['vlrDefinido']) || limpar(ass['vlrTransacao']) || 'Não informado',
      nomeProprietario: limpar(ass['vendedor']) || 'Não informado',
      papelProprietario: 'Vendedor',
      nomeOutraParte: limpar(ass['comprador']) ? `${limpar(ass['comprador'])} (Comprador)` : '',
      observacoesTranscritas: [limpar(esc['observacoes']), limpar(esc['observacoesI']), limpar(ass['observacoes'])].filter(Boolean).join(' | '),
      fonteArquivistica: limpar(ass['documento']) ? `${limpar(ass['documento'])} - ${limpar(ass['local'])}` : 'Arquivo Histórico Municipal de Machado',
      statusCuradoria: 'Aprovado',
      pesquisadorResponsavel: 'Acervo GPCM / IFSULDEMINAS',
      criadoEm: now
    });
    totalImportados++;
  });
});

importarTudo();
console.log(`✅ Importação concluída! ${totalImportados} registros gravados em ${dbPath}`);
db.close();