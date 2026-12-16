const express=require('express');
const app=express();
app.use(express.json({limit:'50mb',verify:(req,res,buf)=>{ if((req.originalUrl||'').startsWith('/lico')) req.rawBody=buf; }}));
app.use((req,res,next)=>{
  res.header('Access-Control-Allow-Origin','*');
  res.header('Access-Control-Allow-Methods','GET,POST,OPTIONS');
  res.header('Access-Control-Allow-Headers','Content-Type,x-api-key,x-app-senha');
  if(req.method==='OPTIONS') return res.sendStatus(200);
  next();
});
// ── Verificação do Webhook (Meta) ────────────────────────────────────────────
app.get('/webhook', (req, res) => {
  const VERIFY_TOKEN = process.env.META_VERIFY_TOKEN || 'hunters2026';
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];
  if (mode === 'subscribe' && token === VERIFY_TOKEN) {
    console.log('WEBHOOK_VERIFICADO_META');
    res.status(200).send(challenge);
  } else {
    console.log('WEBHOOK_VERIFICACAO_FALHOU', { mode, token });
    res.sendStatus(403);
  }
});
// ── Supabase (REST direto, sem SDK) ──────────────────────────────────────────
const SUPA_URL = process.env.SUPABASE_URL || '';
const SUPA_KEY = process.env.SUPABASE_SECRET_KEY || '';
async function supaInsert(tabela, dados){
  if(!SUPA_URL||!SUPA_KEY) return;
  try{
    await fetch(`${SUPA_URL}/rest/v1/${tabela}`,{
      method:'POST',
      headers:{'Content-Type':'application/json','apikey':SUPA_KEY,'Authorization':`Bearer ${SUPA_KEY}`,'Prefer':'return=minimal'},
      body:JSON.stringify(dados)
    });
  }catch(e){console.error(`Supabase insert ${tabela}:`,e.message);}
}
async function supaUpsert(tabela, dados, campoConflito){
  if(!SUPA_URL||!SUPA_KEY) return;
  try{
    await fetch(`${SUPA_URL}/rest/v1/${tabela}`,{
      method:'POST',
      headers:{'Content-Type':'application/json','apikey':SUPA_KEY,'Authorization':`Bearer ${SUPA_KEY}`,'Prefer':`resolution=merge-duplicates,return=minimal`,'on-conflict':campoConflito},
      body:JSON.stringify(dados)
    });
  }catch(e){console.error(`Supabase upsert ${tabela}:`,e.message);}
}
async function supaUpdate(tabela, filtro, dados){
  if(!SUPA_URL||!SUPA_KEY) return;
  try{
    const params=Object.entries(filtro).map(([k,v])=>`${k}=eq.${encodeURIComponent(v)}`).join('&');
    await fetch(`${SUPA_URL}/rest/v1/${tabela}?${params}`,{
      method:'PATCH',
      headers:{'Content-Type':'application/json','apikey':SUPA_KEY,'Authorization':`Bearer ${SUPA_KEY}`,'Prefer':'return=minimal'},
      body:JSON.stringify(dados)
    });
  }catch(e){console.error(`Supabase update ${tabela}:`,e.message);}
}
async function supaSelect(tabela, filtro){
  if(!SUPA_URL||!SUPA_KEY) return null;
  try{
    const params=Object.entries(filtro).map(([k,v])=>`${k}=eq.${encodeURIComponent(v)}`).join('&');
    const r=await fetch(`${SUPA_URL}/rest/v1/${tabela}?${params}&select=*`,{
      headers:{'apikey':SUPA_KEY,'Authorization':`Bearer ${SUPA_KEY}`}
    });
    return await r.json();
  }catch(e){console.error(`Supabase select ${tabela}:`,e.message);return null;}
}
// ── Constantes e estado ──────────────────────────────────────────────────────
const conversas={};
const aprovadosEnviados={};
const VALIDADE_CERT={
  'NR-37':5*365,'NR-35':2*365,'NR-10':2*365,'NR-20':2*365,
  'NR-33':365,'NR-23':365,'NR-05':365,'NR-36':365,'NR-34-ESTANQUEIDADE':365,
  'THUET':4*365,'CBSP-HOMOLOGADO':5*365,'CBSP-PROVISORIO':90,
  'CA-EBS':5*365,'GMDSS':5*365,'STCW':5*365,'CIR':5*365
};
const GLOSSARIO={
  'cbsp':'Certificado Básico de Segurança em Plataformas',
  'thuet':'Treinamento de Escape Subaquático de Helicóptero (Tropical Helicopter Underwater Escape Training — OPITO)',
  'ca-ebs':'Sistema de Respiração de Emergência com Ar Comprimido (Compressed Air Emergency Breathing System — OPITO)',
  'cir':'Caderneta de Inscrição e Registro do aquaviário (Seaman Book)',
  'nr-37':'Norma Regulamentadora de Plataformas de Petróleo',
  'nr-35':'Trabalho em Altura','nr-33':'Espaços Confinados',
  'nr-10':'Segurança em Instalações Elétricas',
  'stcw':'Standards of Training, Certification and Watchkeeping',
  'gmdss':'Sistema Global de Socorro e Segurança Marítima',
  'orp':'Oficial de Rádio Plataforma','dp':'Dynamic Positioning',
  'bosun':'Contramestre','pumpman':'Bombeador / Operador de Carga',
  'osc':'Operador de Sonda','moc':'Motorista de Convés'
};
const FUNCOES_MARITIMAS=[
  'CLC','CCB','1ON','2ON','MCB','CTR','MNC','MOC','MAC',
  'OSM','1OM','2OM','CDM','ELT','MNM','MOM','MAM',
  'CZR','TAA','ENF',
  'IST','Tec Mec','Tec Lab','OPC','HA','Rigger','BCO','Sup Carg',
  'Sup Merg','Cargo Tech','OGD','TST','Mont And','BBD','Mec',
  'Sold','Cald','Tec Plan','Mooring Master','ROP'
];
// ── Matrizes de treinamento por cliente (SBM e MODEC) ────────────────────────
// Dados gerados das planilhas oficiais: SBM (14/12/2026) e MODEC (matriz oficial, aba OFFSHORE).
// x = obrigatório | c = condicional (só se a vaga/escopo exigir)
const CERT_NOMES={"CBSP":"CBSP / BST (Curso Básico de Segurança de Plataforma)","AFF":"Combate a Incêndio Avançado (Advanced Fire Fighting)","TANKER_BASIC":"Operações de Carga em Navios-Tanque — Básico (STCW A-V/1-1)","TANKER_ADV":"Operações de Carga em Petroleiros — Avançado (Advanced Tanker Cargo Operations)","CESS":"CESS — Embarcações de Sobrevivência e Salvamento","GMDSS":"GMDSS — Radiooperador (GOC/ROC)","DG_AIR":"Mercadorias Perigosas via Aérea","SECURITY_DUTIES":"Proficiência em Deveres de Segurança Designados (STCW A-VI/6-2)","NR33_16":"NR-33 Espaço Confinado 16h","NR33_40":"NR-33 Supervisor de Espaço Confinado 40h","RIGGING":"Rigging/Amarração NR-37/NR-34","CRANE_NR37":"Curso Complementar Operador de Guindaste NR-37","SCAFF_INSP":"Inspeção de Andaime NR-34 (Scaffolding Inspection)","NR35":"NR-35 Trabalho em Altura","MCIA":"MCIA — Helideck (Combate a Incêndio de Aviação)","NR13_A":"NR-13 Caldeiras (Anexo I-A)","NR13_B":"NR-13 Vasos de Pressão (Anexo I-B)","NR10":"NR-10 Básico","LEAK_TEST":"NR-34 Teste de Estanqueidade (Leak Testing)","NR37_BASIC":"NR-37 Básico (Plataformas)","NR37_ADV":"NR-37 Avançado (Plataformas)","DG_SEA":"Mercadorias Perigosas por Mar (IMDG)","MAINT_SUP":"Certificação Supervisor de Manutenção","BARGE_SUP":"Certificação Supervisor de Lastro (Barge Supervisor)","BCO":"Certificação BCO (Ballast Control Operator)","ACLS":"ACLS / ECC (Suporte Avançado de Vida em Cardiologia)","ATLS":"ATLS / ITLS (Suporte Avançado de Vida no Trauma)","THUET":"THUET / HUET (OPITO)","CRANE_L3":"Operações de Guindaste Offshore Nível 3","CA_EBS":"CA-EBS (OPITO)","PMSI":"PMSI — Indução de Segurança Pré-Mobilização (online, link enviado pela SBM)","GOLDEN_RULES":"Regras de Ouro Petrobras","HYDROJET":"Operação de Hidrojato NR-12/NR-34","SCAFF_APPR":"Noções de Andaime NR-34 (Scaffolding Appreciation)","HOTWORK_OBS":"Observador de Trabalho a Quente NR-34","FOOD_HANDLER":"Manipulação de Alimentos NR-37","IRATA":"Acesso por Corda IRATA (N1/N2/N3)","RADIATION":"Radiações Ionizantes NR-37","SBM_ISO14001":"SBM — Conscientização Ambiental e ISO 14001","MANUAL_HANDLING":"Movimentação Manual de Cargas NR-17"};
const SBM_CREW=[{"en":"Laboratory Technician","pt":"Técnico de Laboratório","n":["Laboratory Technician","Técnico de Laboratório"],"x":["CBSP","NR33_16","NR35","NR37_BASIC","NR37_ADV","THUET","CA_EBS"],"c":[],"jd":"JD21","exp":"formação em Química, 2 anos como Téc. de Laboratório em processamento de hidrocarbonetos (FPSO de preferência)."},{"en":"Maintenance Superintendent","pt":"Superintendente de Manutenção","n":["Maintenance Superintendent","Superintendente de Manutenção"],"x":["CBSP","NR33_40","NR35","NR10","LEAK_TEST","NR37_BASIC","NR37_ADV","MAINT_SUP","THUET","CA_EBS"],"c":["AFF","CESS"]},{"en":"Engine Room Supervisor","pt":"Supervisor de Praça de Máquinas","n":["Engine Room Supervisor","Supervisor de Praça de Máquinas"],"x":["CBSP","SECURITY_DUTIES","NR33_40","NR35","NR13_A","NR13_B","NR37_BASIC","NR37_ADV","THUET","CA_EBS"],"c":["AFF","CESS","NR10"]},{"en":"Assistant Maintenance Supervisor","pt":"Assistente de Supervisor de Manutenção","n":["Assistant Maintenance Supervisor","Assistente de Supervisor de Manutenção"],"x":["CBSP","NR33_16","NR35","NR13_A","NR13_B","NR37_BASIC","NR37_ADV","THUET","CA_EBS"],"c":["NR10"]},{"en":"Maintenance Operator","pt":"2º Oficial de Máquinas","n":["Maintenance Operator","2º Oficial de Máquinas"],"x":["CBSP","NR33_16","NR35","NR13_A","NR13_B","LEAK_TEST","NR37_BASIC","NR37_ADV","THUET","CA_EBS"],"c":[],"jd":"JD32","exp":"3 anos embarcado em máquinas (STCW A-III/4 ou EOOW A-III/1), solda/ajuste, VLCC ou FPSO desejável."},{"en":"Electrical Supervisor","pt":"Supervisor de Elétrica","n":["Electrical Supervisor","Supervisor de Elétrica"],"x":["CBSP","NR33_16","NR35","NR10","NR37_BASIC","NR37_ADV","THUET","CA_EBS"],"c":[]},{"en":"Electrical Technician","pt":"Técnico de Elétrica","n":["Electrical Technician","Técnico de Elétrica"],"x":["CBSP","NR33_16","NR35","NR10","NR37_BASIC","NR37_ADV","THUET","CA_EBS"],"c":[],"jd":"JD24","exp":"ONC/HNC/NVQ Nível 3 em Manutenção Elétrica, mín. 5 anos (2 offshore desejável), COMP-EX."},{"en":"Instrument Supervisor","pt":"Supervisor de Instrumentação","n":["Instrument Supervisor","Supervisor de Instrumentação"],"x":["CBSP","NR33_16","NR35","NR10","NR37_BASIC","NR37_ADV","THUET","CA_EBS"],"c":[]},{"en":"Instrument Technician","pt":"Técnico de Instrumentação","n":["Instrument Technician","Técnico de Instrumentação"],"x":["CBSP","NR33_16","NR35","NR10","NR37_BASIC","NR37_ADV","THUET","CA_EBS"],"c":[],"jd":"JD25","exp":"N/SVQ/HNC/HND em Instrumentação, 3 anos (offshore de preferência), COMP-EX de preferência."},{"en":"DCS Specialist","pt":"Eletrônico","n":["DCS Specialist","Eletrônico"],"x":["CBSP","NR33_16","NR35","NR10","NR37_BASIC","NR37_ADV","THUET","CA_EBS"],"c":[]},{"en":"Mechanical Supervisor","pt":"Supervisor de Mecânica","n":["Mechanical Supervisor","Supervisor de Mecânica"],"x":["CBSP","NR33_40","NR35","NR13_B","NR37_BASIC","NR37_ADV","THUET","CA_EBS"],"c":["AFF"]},{"en":"Mechanical Technician","pt":"Técnico de Mecânica","n":["Mechanical Technician","Técnico de Mecânica"],"x":["CBSP","NR33_16","NR35","NR13_B","NR37_BASIC","NR37_ADV","THUET","CA_EBS"],"c":["MCIA"],"jd":"JD26","exp":"N/SVQ/HNC/HND em Mecânica, 3 anos (offshore de preferência)."},{"en":"Store Keeper","pt":"Almoxarife","n":["Store Keeper","Almoxarife"],"x":["CBSP","NR33_16","NR35","NR37_BASIC","NR37_ADV","THUET","CA_EBS"],"c":["DG_AIR","DG_SEA"],"jd":"JD28","exp":"3 anos na indústria marítima/petróleo (FPSO de preferência), sistemas de inventário em PC."},{"en":"Assistant Store Keeper","pt":"Assitente de Almoxarife","n":["Assistant Store Keeper","Assitente de Almoxarife"],"x":["CBSP","NR33_16","NR35","NR37_BASIC","NR37_ADV","THUET","CA_EBS"],"c":["DG_AIR","DG_SEA"],"jd":"JD38","exp":"1 ano na indústria marítima/petróleo (FPSO de preferência)."},{"en":"Mooring Master","pt":"Mestre de Amarração","n":["Mooring Master","Mestre de Amarração"],"x":["CBSP","NR33_40","NR35","NR37_BASIC","NR37_ADV","THUET","CA_EBS"],"c":["TANKER_ADV","CESS","DG_AIR"]},{"en":"Cargo Superintendent","pt":"Superintendente de Carga","n":["Cargo Superintendent","Superintendente de Carga"],"x":["CBSP","TANKER_ADV","NR33_40","NR35","LEAK_TEST","NR37_BASIC","NR37_ADV","BARGE_SUP","THUET","CA_EBS"],"c":["CESS","DG_AIR"]},{"en":"Cargo Supervisor","pt":"Supervisor de Carga","n":["Cargo Supervisor","Supervisor de Carga"],"x":["CBSP","AFF","TANKER_ADV","SECURITY_DUTIES","NR33_40","RIGGING","NR35","LEAK_TEST","NR37_BASIC","NR37_ADV","BCO","THUET","CA_EBS"],"c":["CESS"],"jd":"JD10","req":"STCW mínimo II/2 + CIR","exp":"STCW II/2 (Imediato ≥3000 GT), 3 anos em petroleiros de óleo cru (VLCC de preferência) como OOW, FPSO uma vantagem."},{"en":"Cargo Operator","pt":"Operador de Carga","n":["Cargo Operator","Operador de Carga"],"x":["CBSP","TANKER_BASIC","NR33_16","RIGGING","NR35","LEAK_TEST","NR37_BASIC","NR37_ADV","THUET","CA_EBS"],"c":["CESS"],"jd":"JD31","req":"CIR de CDM + STCW III/4","exp":"3 anos como Bombeador (Pumpman) em petroleiros (VLCC de preferência), STCW A-II/4."},{"en":"GP Foreman","pt":"Mestre de Cabotagem","n":["GP Foreman","Mestre de Cabotagem"],"x":["CBSP","SECURITY_DUTIES","NR33_16","RIGGING","NR35","NR37_BASIC","NR37_ADV","THUET","CA_EBS"],"c":["CESS","DG_AIR","MCIA","DG_SEA"],"jd":"JD34","exp":"STCW A-II/4 mínimo, 5 anos em navios oceânicos (2+ como Contramestre em petroleiros, VLCC de preferência)."},{"en":"GP Operator AB","pt":"Marinheiro de Convés","n":["GP Operator AB","Marinheiro de Convés"],"x":["CBSP","NR33_16","RIGGING","NR35","NR37_BASIC","NR37_ADV","THUET","CA_EBS"],"c":["CESS","DG_AIR","MCIA","DG_SEA"],"jd":"JD36","req":"CIR","exp":"mais de 2 anos em função de convés (offshore ou marítimo), STCW A-II/5."},{"en":"GP Operator","pt":"Homem de Área","n":["GP Operator","Homem de Área"],"x":["CBSP","NR33_16","RIGGING","NR35","NR37_BASIC","NR37_ADV","THUET","CA_EBS"],"c":["CESS","DG_AIR","MCIA","DG_SEA"],"jd":"JD-GP","exp":"ensino fundamental completo, inglês básico, mín. 1 ano comprovado em movimentação de carga offshore."},{"en":"Crane Driver","pt":"Operador de Guindaste","n":["Crane Driver","Operador de Guindaste"],"x":["CBSP","SECURITY_DUTIES","NR33_16","RIGGING","CRANE_NR37","NR35","NR37_BASIC","NR37_ADV","THUET","CRANE_L3","CA_EBS"],"c":["DG_AIR","MCIA","DG_SEA"],"jd":"JD35","exp":"Operação de Guindaste Nível 3, experiência offshore em guindaste/rigging/convés, STCW A-II/4 de preferência."},{"en":"Safety Officer","pt":"Técnico de segurança","n":["Safety Officer","Técnico de segurança"],"x":["CBSP","AFF","NR33_40","RIGGING","SCAFF_INSP","NR35","LEAK_TEST","NR37_BASIC","NR37_ADV","THUET","CA_EBS"],"c":["DG_AIR","MCIA","DG_SEA"],"jd":"JD7","exp":"NEBOSH Cert mínimo (Diploma uma vantagem), 5 anos em produção de hidrocarbonetos ou como Téc. de Segurança, FPSO de preferência."},{"en":"Assistant Safety Officer","pt":"Técnico de Segurança (Assistente)","n":["Assistant Safety Officer","Técnico de Segurança (Assistente)"],"x":["CBSP","NR33_16","RIGGING","SCAFF_INSP","NR35","NR37_BASIC","NR37_ADV","THUET","CA_EBS"],"c":["DG_AIR","MCIA","DG_SEA"],"jd":"JD8","exp":"manutenção de FFE/LSA, operações de helicóptero, FPSO de preferência."},{"en":"Medic/Doctor","pt":"Enfermeiro / Médico","n":["Medic","Doctor","Enfermeiro","Médico"],"x":["CBSP","NR35","NR37_BASIC","NR37_ADV","ACLS","ATLS","THUET","CA_EBS"],"c":["NR33_16"]},{"en":"Radio Operator","pt":"operador de Rádio","n":["Radio Operator","operador de Rádio"],"x":["CBSP","GMDSS","NR37_BASIC","NR37_ADV","THUET","CA_EBS"],"c":["NR35"],"jd":"JD29","exp":"qualificação em radiooperações ou STCW A-IV/2, Excel/Word, manutenção de telecom desejável."},{"en":"Equipment Inspector","pt":"Inspetor de Equipamentos","n":["Equipment Inspector","Inspetor de Equipamentos"],"x":["CBSP","NR33_16","NR35","NR13_B","LEAK_TEST","NR37_BASIC","NR37_ADV","THUET","CA_EBS"],"c":[]}];
const SBM_GERAL=[{"en":"Fitter","pt":"Caldeireiro","n":["Fitter","Caldeireiro"],"x":["CBSP","THUET","PMSI","NR37_BASIC","GOLDEN_RULES","CA_EBS","RIGGING","HOTWORK_OBS"],"c":["NR37_ADV","NR35","NR33_16","IRATA","RADIATION"]},{"en":"Fitter Supervisor","pt":"Supervisor de Caldeiraria","n":["Fitter Supervisor","Supervisor de Caldeiraria"],"x":["CBSP","THUET","PMSI","NR37_BASIC","GOLDEN_RULES","CA_EBS","RIGGING","HOTWORK_OBS"],"c":["NR37_ADV","NR35","NR33_16","RADIATION"]},{"en":"Welder","pt":"Soldador","n":["Welder","Soldador"],"x":["CBSP","THUET","PMSI","NR37_BASIC","GOLDEN_RULES","CA_EBS","HOTWORK_OBS"],"c":["NR37_ADV","NR35","NR33_16","IRATA"]},{"en":"Welding Inspector","pt":"Inspetor de Soldagem","n":["Welding Inspector","Inspetor de Soldagem"],"x":["CBSP","THUET","PMSI","NR37_BASIC","GOLDEN_RULES","CA_EBS","HOTWORK_OBS"],"c":["NR37_ADV","NR35","NR33_16","IRATA"]},{"en":"Ultrasound Inspector","pt":"Inspetor de Ultrassom","n":["Ultrasound Inspector","Inspetor de Ultrassom"],"x":["CBSP","THUET","PMSI","NR37_BASIC","GOLDEN_RULES","CA_EBS"],"c":["NR37_ADV","NR35","NR33_16","IRATA"]},{"en":"X Ray Inspector","pt":"Inspetor de Raio X","n":["X Ray Inspector","Inspetor de Raio X"],"x":["CBSP","THUET","PMSI","NR37_BASIC","GOLDEN_RULES","CA_EBS","RADIATION"],"c":["NR37_ADV","NR35","NR33_16","IRATA"]},{"en":"Scaffolder","pt":"Montador de Andaime","n":["Scaffolder","Montador de Andaime"],"x":["CBSP","THUET","PMSI","NR37_BASIC","GOLDEN_RULES","CA_EBS","NR35","SCAFF_APPR","HOTWORK_OBS","RADIATION"],"c":["NR37_ADV","NR33_16","IRATA"]},{"en":"Scaffolding Supervisor","pt":"Encarregado (Supervisor) de Andaime","n":["Scaffolding Supervisor","Encarregado (Supervisor) de Andaime"],"x":["CBSP","THUET","PMSI","NR37_BASIC","GOLDEN_RULES","CA_EBS","NR35","SCAFF_INSP","HOTWORK_OBS","RADIATION"],"c":["NR37_ADV","NR33_16"]},{"en":"Mechanical Supervisor","pt":"Supervisor de Mecânica","n":["Mechanical Supervisor","Supervisor de Mecânica"],"x":["CBSP","THUET","PMSI","NR37_BASIC","GOLDEN_RULES","CA_EBS","RIGGING","MANUAL_HANDLING"],"c":["NR37_ADV","NR35","NR33_40","NR13_B","IRATA"]},{"en":"Mechanic Technician","pt":"Técnico de Mecânica","n":["Mechanic Technician","Técnico de Mecânica"],"x":["CBSP","THUET","PMSI","NR37_BASIC","GOLDEN_RULES","CA_EBS","RIGGING","RADIATION","MANUAL_HANDLING"],"c":["NR37_ADV","NR35","NR33_16","NR13_B","IRATA"]},{"en":"PSV Mechanic Technician","pt":"Técnico de Mecânica PSV","n":["PSV Mechanic Technician","Técnico de Mecânica PSV"],"x":["CBSP","THUET","PMSI","NR37_BASIC","GOLDEN_RULES","CA_EBS","MANUAL_HANDLING"],"c":["NR37_ADV","NR35","NR33_16","NR13_B","IRATA"]},{"en":"Electrical Supervisor","pt":"Supervisor de Elétrica","n":["Electrical Supervisor","Supervisor de Elétrica"],"x":["CBSP","THUET","PMSI","NR37_BASIC","GOLDEN_RULES","CA_EBS","NR10"],"c":["NR37_ADV","NR35","NR33_40"]},{"en":"Electrical Technician","pt":"Técnico de Elétrica","n":["Electrical Technician","Técnico de Elétrica"],"x":["CBSP","THUET","PMSI","NR37_BASIC","GOLDEN_RULES","CA_EBS","NR10","RADIATION"],"c":["NR37_ADV","NR35","NR33_16","RIGGING","IRATA"]},{"en":"Instrument Supervisor","pt":"Supervisor de Instrumentação","n":["Instrument Supervisor","Supervisor de Instrumentação"],"x":["CBSP","THUET","PMSI","NR37_BASIC","GOLDEN_RULES","CA_EBS"],"c":["NR37_ADV","NR35","NR33_40","IRATA"]},{"en":"Instrument Technician","pt":"Técnico de Instrumentação","n":["Instrument Technician","Técnico de Instrumentação"],"x":["CBSP","THUET","PMSI","NR37_BASIC","GOLDEN_RULES","CA_EBS"],"c":["NR37_ADV","NR35","NR33_16","IRATA"]},{"en":"Automation","pt":"Telecom","n":["Automation","Telecom Technician","Técnico de Automação","Telecom"],"x":["CBSP","THUET","PMSI","NR37_BASIC","GOLDEN_RULES","CA_EBS"],"c":["NR37_ADV","NR35","NR33_16","IRATA"]},{"en":"Field Engineer","pt":"Engenheiro de Campo","n":["Field Engineer","Engenheiro de Campo"],"x":["CBSP","THUET","PMSI","NR37_BASIC","GOLDEN_RULES","CA_EBS"],"c":["NR37_ADV","NR35","NR33_16"]},{"en":"Instructor","pt":"Técnico Administrativo","n":["Instructor","Admnistrative Technician","Instrutor","Técnico Administrativo"],"x":["CBSP","THUET","PMSI","NR37_BASIC","GOLDEN_RULES","CA_EBS"],"c":["NR37_ADV"]},{"en":"Auditor","pt":"Auditor","n":["Auditor"],"x":["CBSP","THUET","PMSI","NR37_BASIC","GOLDEN_RULES","CA_EBS"],"c":["NR37_ADV"]},{"en":"Campboss","pt":"Comissário","n":["Campboss","Comissário"],"x":["CBSP","THUET","PMSI","NR37_BASIC","GOLDEN_RULES","CA_EBS","SBM_ISO14001"],"c":["NR37_ADV"]},{"en":"Catering member","pt":"Integrante de Hotelaria","n":["Catering member","Integrante de Hotelaria"],"x":["CBSP","THUET","PMSI","NR37_BASIC","GOLDEN_RULES","CA_EBS","FOOD_HANDLER","MANUAL_HANDLING"],"c":["NR37_ADV"]},{"en":"Thermal Insulator","pt":"Isolador Térmico","n":["Thermal Insulator","Isolador Térmico"],"x":["CBSP","THUET","PMSI","NR37_BASIC","GOLDEN_RULES","CA_EBS"],"c":["NR37_ADV","NR35","NR33_16","IRATA"]},{"en":"Rigger","pt":"Armador","n":["Rigger","Armador"],"x":["CBSP","THUET","PMSI","NR37_BASIC","GOLDEN_RULES","CA_EBS","RIGGING"],"c":["NR37_ADV","NR35","NR33_16","IRATA"]},{"en":"Irata Climber","pt":"Escalador Irata","n":["Irata Climber","Escalador Irata"],"x":["CBSP","THUET","PMSI","NR37_BASIC","GOLDEN_RULES","CA_EBS","NR35","IRATA"],"c":["NR37_ADV","NR33_16"]},{"en":"Irata Climber Supervisor","pt":"Escalador Irata Supervisor","n":["Irata Climber Supervisor","Escalador Irata Supervisor"],"x":["CBSP","THUET","PMSI","NR37_BASIC","GOLDEN_RULES","CA_EBS","NR35","IRATA"],"c":["NR37_ADV","NR33_40"]},{"en":"Hydrojatist","pt":"Hidrojatista","n":["Hydrojatist","Hidrojatista"],"x":["CBSP","THUET","PMSI","NR37_BASIC","GOLDEN_RULES","CA_EBS","HYDROJET"],"c":["NR37_ADV","NR35","NR33_16"]},{"en":"Painting Inspector","pt":"Inspetor de Pintura","n":["Painting Inspector","Inspetor de Pintura"],"x":["CBSP","THUET","PMSI","NR37_BASIC","GOLDEN_RULES","CA_EBS"],"c":["NR37_ADV","NR35","NR33_40","IRATA"]},{"en":"Painting Supervisor","pt":"Supervisor de Pintura","n":["Painting Supervisor","Supervisor de Pintura"],"x":["CBSP","THUET","PMSI","NR37_BASIC","GOLDEN_RULES","CA_EBS"],"c":["NR37_ADV","NR35","NR33_40"]},{"en":"Painter","pt":"Pintor","n":["Painter","Pintor"],"x":["CBSP","THUET","PMSI","NR37_BASIC","GOLDEN_RULES","CA_EBS"],"c":["NR37_ADV","NR35","NR33_16","IRATA"]},{"en":"Lubrication Technician","pt":"Técnico em Lubrificação","n":["Lubrication Technician","Técnico em Lubrificação"],"x":["CBSP","THUET","PMSI","NR37_BASIC","GOLDEN_RULES","CA_EBS"],"c":["NR37_ADV"]},{"en":"Habitat operator","pt":"Operador de Habitat","n":["Habitat operator","Operador de Habitat"],"x":["CBSP","THUET","PMSI","NR37_BASIC","GOLDEN_RULES","CA_EBS"],"c":["NR37_ADV"]},{"en":"Cooling Technician","pt":"Técnico em Refrigeração","n":["Cooling Technician","Técnico em Refrigeração"],"x":["CBSP","THUET","PMSI","NR37_BASIC","GOLDEN_RULES","CA_EBS"],"c":["NR37_ADV"]},{"en":"Safety Officer","pt":"Técnico de Segurança","n":["Safety Officer","Técnico de Segurança"],"x":["CBSP","THUET","PMSI","NR37_BASIC","GOLDEN_RULES","CA_EBS","RADIATION"],"c":["NR37_ADV"]},{"en":"Diving Supervisor","pt":"Supervisor de Mergulho","n":["Diving Supervisor","Supervisor de Mergulho"],"x":["CBSP","THUET","PMSI","NR37_BASIC","GOLDEN_RULES","CA_EBS"],"c":["NR37_ADV"]},{"en":"Diver","pt":"Mergulhador","n":["Diver","Mergulhador"],"x":["CBSP","THUET","PMSI","NR37_BASIC","GOLDEN_RULES","CA_EBS"],"c":["NR37_ADV"]},{"en":"Tank","pt":"Vaso","n":["Tank","Vessel Cleaner","Limpador de Tanque","Vaso"],"x":["CBSP","THUET","PMSI","NR37_BASIC","GOLDEN_RULES","CA_EBS","NR33_16","RADIATION"],"c":["NR37_ADV"]},{"en":"Calibration","pt":"Técnico de Medição","n":["Calibration","Measuring Technician","Técnico de Medição"],"x":["CBSP","THUET","PMSI","NR37_BASIC","GOLDEN_RULES","CA_EBS"],"c":["NR37_ADV","NR35"]},{"en":"ROV Operator","pt":"Operador de ROV","n":["ROV Operator","Operador de ROV"],"x":["CBSP","THUET","PMSI","NR37_BASIC","GOLDEN_RULES","CA_EBS"],"c":["NR37_ADV"]},{"en":"Pest Control (Bug Killer)","pt":"Controle de Pragas","n":["Pest Control (Bug Killer)","Controle de Pragas"],"x":["CBSP","THUET","PMSI","NR37_BASIC","GOLDEN_RULES","CA_EBS"],"c":["NR37_ADV"]},{"en":"Piping Technician","pt":"Técnico de Tubulação","n":["Piping Technician","Técnico de Tubulação"],"x":["CBSP","THUET","PMSI","NR37_BASIC","GOLDEN_RULES","CA_EBS","NR35","NR33_16"],"c":["NR37_ADV"]},{"en":"3D Scan Technician","pt":"Técnico de 3D Scan","n":["3D Scan Technician","Técnico de 3D Scan"],"x":["CBSP","THUET","PMSI","NR37_BASIC","GOLDEN_RULES","CA_EBS","NR33_16"],"c":["NR37_ADV"]},{"en":"Aplicador de Polímero","pt":"Polymer Applicator","n":["Aplicador de Polímero","Polymer Applicator"],"x":["CBSP","THUET","PMSI","NR37_BASIC","GOLDEN_RULES","CA_EBS"],"c":["NR37_ADV","NR35","NR33_16","HOTWORK_OBS","IRATA"]},{"en":"Delineador","pt":"Maintenance Planner","n":["Delineador","Maintenance Planner"],"x":["CBSP","THUET","PMSI","NR37_BASIC","GOLDEN_RULES","CA_EBS"],"c":["NR37_ADV","NR35","NR33_16","HOTWORK_OBS","IRATA"]}];
const MODEC_TREINOS={"CBSP":{"en":"BST - Platform Basic Safety Course","pt":"CBSP - Curso Básico de Segurança de Plataforma","m":60,"h":"40h","mod":"Face to Face"},"C.P.S.O.":{"en":"MFA - Medical First Aid Course","pt":"CPSO - Curso de Primeiros Socorros","m":null,"h":"52h","mod":"Face to Face"},"CACI":{"en":"AFF - Advanced Fire Fighting Course","pt":"CACI - Curso Avançado de Combate a Incêndio","m":60,"h":"40h","mod":"Face to Face"},"1CESS":{"en":"SCRB - Survival Craft and Rescue Boats Course","pt":"CESS - Curso de Embarcações de Sobrevivência e Salvamento","m":60,"h":"40h","mod":"Face to Face"},"TICB":{"en":"ITS - Intermediate Training for Survival Craft Operators","pt":"TICB - Treinamento Intermediário para Condutores de Baleeiras","m":30,"h":"8h","mod":"Face to Face"},"CERR":{"en":"FRB - Fast Rescue Boats Course","pt":"CERR - Curso de Embarcações Rápidas de Resgate","m":60,"h":"32h","mod":"Face to Face"},"M.C.I.A.":{"en":"HLO - Helicopter Landing Officer, ALPH","pt":"MCIA - Curso de Manobra e Combate a Incêndio de Aviação, ALPH","m":24,"h":"40h","mod":"Face to Face"},"1GMDSS":{"en":"GMDSS - Global Maritime Distress and Safety System","pt":"GMDSS - Curso Especial de Radio Operador Geral","m":60,"h":"80h","mod":"Face to Face"},"ITLS":{"en":"ITLS - International Trauma Life Support Course","pt":"ITLS - Curso Pré-Hospitalar na Área de Trauma","m":24,"h":"16h","mod":"Face to Face"},"ACLS":{"en":"ACLS - Advanced Cardiovascular Life Support","pt":"ACLS - Suporte Avançado de Vida Cardiovascular","m":24,"h":"16h","mod":"Face to Face"},"MEMIR":{"en":"MEMIR - Major Emergency Management Initial Response","pt":"MEMIR - Curso Especial de Gerenciamento de Grandes Emergências","m":null,"h":"32h","mod":"Face to Face"},"OIM CE":{"en":"OIM Controlling Emergencies","pt":"OIM-CE - Gerente de Instalações Offshore Controle de Emergências","m":null,"h":"8h","mod":"Face to Face"},"TAAPIC12":{"en":"Initial Course on Air Transport of Dangerous Goods (TAAP - Category 12)","pt":"Curso Inicial de Transporte Aéreo de Artigos Perigosos (TAAP - Categoria 12)","m":24,"h":"8h","mod":"On Line"},"TAAPPC12":{"en":"Periodic Course on Air Transport of Dangerous Goods (TAAP - Category 12)","pt":"Curso Periódico de Transporte Aéreo de Artigos Perigosos (TAAP - Categoria 12)","m":24,"h":"4h","mod":"On Line"},"AVSECB":{"en":"Basic Course in Civil Aviation Security - AVSEC","pt":"Curso Básico em Segurança da Aviação Civil - AVSEC","m":24,"h":"40h","mod":"Face to Face"},"AVSECR":{"en":"Basic Civil Aviation Security Refresher Course - AVSEC","pt":"Reciclagem do Curso Básico em Segurança da Aviação Civil - AVSEC","m":24,"h":"20h","mod":"Face to Face"},"EPINR06":{"en":"NR06 - Personal Protective Equipment (PPE)","pt":"NR06 - Equipamento de Proteção Individual (EPI)","m":24,"h":"30min","mod":"On Line"},"NR10B40H":{"en":"NR10 - Basic Training Electrical Installation and Services Safety 40h","pt":"NR10 - Curso Básico Segurança em Instalações e Serviços com Eletricidade 40h","m":24,"h":"40h","mod":"Face to Face"},"NR10REC":{"en":"NR10 - Safety for Electrical Installations and Services — Refresher","pt":"NR10 - Segurança em Instalações e Serviços com Eletricidade — Reciclagem","m":24,"h":"16h","mod":"On Line"},"NR10EX":{"en":"NR10 - Hazardous Area and Explosive Atmosphere Course","pt":"NR10 - Curso de Área Classificada e Atmosfera Explosiva","m":60,"h":"8h","mod":"On Line"},"N.R.12.T.":{"en":"NR12 - Machinery and Equipment Safety Course","pt":"NR12 - Curso de Segurança no Trabalho em Máquinas e Equipamentos","m":null,"h":"2h","mod":"Hybrid"},"NR1340H":{"en":"NR13 - Safety Training in Process Units Operation 40h","pt":"NR13 - Treinamento de Segurança na Operação de Unidades de Processo 40h","m":null,"h":"40h","mod":"On Line"},"NR13CAL":{"en":"NR13 - Safety Boiler Operations Course","pt":"NR13 - Curso Básico de Segurança na Operação de Caldeiras","m":null,"h":"40h","mod":"On Line"},"M.M.P.Q.":{"en":"Concept of Handling and Manipulation of Chemical Products","pt":"Conceito de Manuseio e Manipulação de Produtos Químicos","m":24,"h":"1h20min","mod":"On Line"},"NR32SHWHS":{"en":"NR32 – Safety and Health at Work in Health Services","pt":"NR32 – Segurança e Saúde no Trabalho em Serviços de Saúde","m":24,"h":"40min","mod":"On Line"},"NR3340H":{"en":"NR33 - Initial Confined Space Supervisor Course 40h","pt":"NR33 - Curso de Capacitação de Supervisores de Entrada em Espaços Confinados 40h","m":12,"h":"40h","mod":"Face to Face"},"NR3316H":{"en":"NR33 - Authorized Entrant and Attendant Training 16h","pt":"NR33 - Capacitação de Trabalhadores Autorizados e Vigias em Espaços Confinados 16h","m":12,"h":"16h","mod":"Face to Face"},"NR338H":{"en":"NR33 - Periodic Training for Entrants, Attendants and Entry Supervisors 8h","pt":"NR33 - Capacitação Periódica para Trabalhadores Autorizados, Vigias e Supervisores de Entrada em Espaço Confinado 8h","m":12,"h":"8h","mod":"Face to Face"},"RESGLID":{"en":"NR33 - Emergency and Rescue Team, Leader Level 32h","pt":"NR33 - Equipe de Emergência e Salvamento, Nível Líder 32h","m":24,"h":"32h","mod":"Face to Face"},"RESOP":{"en":"NR33 - Emergency and Rescue Team, Operational Level 24h","pt":"NR33 - Equipe de Emergência e Salvamento, Nível Operacional 24h","m":24,"h":"24h","mod":"Face to Face"},"NR34EST":{"en":"NR34 - Tightness Test Basic Safety Course","pt":"NR34 - Curso Básico de Segurança em Teste de Estanqueidade","m":12,"h":"24h","mod":"Face to Face"},"NR34ESTPER":{"en":"NR34 - Periodic Training — Tightness Test Safety 8h","pt":"NR34 - Treinamento Periódico do Curso Básico de Segurança em Teste de Estanqueidade 8h","m":12,"h":"8h","mod":"On Line"},"NR34TRABQUE":{"en":"NR34 - Safety Course for Hot Work Activities (General Module, Welding, Cutting Torch, Portable Machines, and Other Hot Work)","pt":"NR34 - Curso Básico de Segurança para Trabalhos a Quente (Módulo Geral, Solda, Maçarico, Máquinas Portáteis e Outros Trabalhos a Quente)","m":60,"h":"20h","mod":"On Line"},"NR34OBS":{"en":"NR34 — Basic Course for Hot Work Observers, 8h","pt":"NR34 — Curso Básico para Observador de Trabalhos a Quente, 8h","m":60,"h":"8h","mod":"Face to Face"},"NR34AND":{"en":"NR34 - Scaffolding Course 16h","pt":"NR34 - Montagem de Andaime 16h","m":60,"h":"16h","mod":"Face to Face"},"N.R.3.5.":{"en":"NR35 - Working at Height — Qualification Training","pt":"NR35 - Treinamento de Capacitação para Trabalho em Altura","m":24,"h":"8h","mod":"Face to Face"},"NR37MOVBAS":{"en":"NR37 — Basic Safety in Cargo Handling and Passenger Transport","pt":"NR37 — Curso Básico de Segurança em Operações de Movimentação de Cargas e Transporte de Pessoas","m":48,"h":"20h","mod":"Face to Face"},"G.U.I.NDAR":{"en":"NR37 — Complementary Course for Crane Operators","pt":"NR37 — Curso Complementar para Operadores de Guindastes","m":48,"h":"20h","mod":"Face to Face"},"NR37SEP":{"en":"NR37 — Complementary Course for High-Voltage Electrical Installations","pt":"NR37 — Curso Complementar para Serviços em Instalações Elétricas em Alta Tensão","m":24,"h":"16h","mod":"On Line"},"N.R.3.7.BT":{"en":"NR37 - Safety and Health on Oil Platforms — Basic Training","pt":"NR37 - Segurança e Saúde em Plataformas de Petróleo — Treinamento Básico","m":60,"h":"6h","mod":"On Line"},"3.7.T.BR":{"en":"NR37 - Safety and Health on Oil Platforms — Basic Refresher","pt":"NR37 - Segurança e Saúde em Plataformas de Petróleo — Reciclagem do Treinamento Básico","m":60,"h":"4h","mod":"On Line"},"3.7.N.R.AT":{"en":"NR37 - Safety and Health on Oil Platforms — Advanced Training","pt":"NR37 - Segurança e Saúde em Plataformas de Petróleo — Treinamento Avançado","m":60,"h":"8h","mod":"On Line"},"NR37AVAREF":{"en":"NR37 - Safety and Health on Oil Platforms — Advanced Training Refresher","pt":"NR37 - Segurança e Saúde em Plataformas de Petróleo — Reciclagem do Treinamento Avançado","m":60,"h":"4h","mod":"On Line"},"NR37AVAPRA":{"en":"NR37 - Safety and Health on Oil Platforms — Practical of Advanced Training","pt":"NR37 - Segurança e Saúde em Plataformas de Petróleo — Prática do Treinamento Avançado","m":60,"h":"1h","mod":"Face to Face"},"CIPLAT12":{"en":"NR37 - Internal Commission for the Prevention of Accidents on Platforms","pt":"NR37 - Comissão Interna de Prevenção de Acidentes em Plataformas","m":24,"h":"20h","mod":"On Line"},"I.O.E.":{"en":"Course for Individuals Occupationally Exposed to Ionizing Radiation","pt":"Curso para Indivíduos Ocupacionalmente Expostos à Radiação Ionizante","m":24,"h":"16h","mod":"On Line"},"R.I.T.":{"en":"Radiation Protection Technical Training","pt":"Formação Técnica de Radioproteção","m":24,"h":"40h","mod":"On Line"},"RRPM":{"en":"Refresher Course for Radiation Protection Technicians — Nuclear Gauges","pt":"Curso de Reciclagem para Técnicos de Radioproteção na área de Medidores Nucleares","m":24,"h":"16h","mod":"On Line"},"P.P.R.1.":{"en":"RPP - Respiratory Protection Program","pt":"PPR - Programa de Proteção Respiratória","m":12,"h":"01h20min","mod":"On Line"},"P.C.A.":{"en":"HCP - Hearing Conservation Program","pt":"PCA - Programa de Conservação Auditiva","m":12,"h":"01h10min","mod":"On Line"},"CNS014":{"en":"Radio Operator Certificate (CNS014)","pt":"Certificado de Radio Operador (CNS014)","m":null,"h":"N/A","mod":"Face to Face"},"T.H.U.E.T.":{"en":"THUET - Tropical Helicopter Underwater Escape Training","pt":"THUET - Treinamento em Escape de Helicópteros Submersos em Águas Tropicais","m":48,"h":"8h","mod":"Face to Face"},"ECOW1":{"en":"MODEC Offshore Electronic Control of Work, Level 1","pt":"Controle Eletrônico de Trabalho Offshore MODEC, Nível 1","m":60,"h":"1h30min","mod":"On Line"},"ECOW2":{"en":"MODEC Offshore Electronic Control of Work, Level 2","pt":"Controle Eletrônico de Trabalho Offshore MODEC, Nível 2","m":60,"h":"1h","mod":"On Line"},"ECOW3":{"en":"MODEC Offshore Electronic Control of Work, Level 3","pt":"Controle Eletrônico de Trabalho Offshore MODEC, Nível 3","m":60,"h":"45min","mod":"On Line"},"ECOW4":{"en":"MODEC Offshore Electronic Control of Work, Level 4","pt":"Controle Eletrônico de Trabalho Offshore MODEC, Nível 4","m":60,"h":"15min","mod":"On Line"},"1RDG":{"en":"Petrobras Golden Rules","pt":"Regras de Ouro Petrobras","m":null,"h":"1h30min","mod":"On Line"},"AIP":{"en":"Accidents in the Oil Industry","pt":"Acidentes na Indústria do Petróleo","m":null,"h":"2h30min","mod":"On Line"},"IMO MSC":{"en":"Safety Training for Individuals Exposed to Asbestos","pt":"Treinamento de Segurança para Indivíduos Expostos ao Asbesto","m":60,"h":"16h","mod":"On Line"},"EQNR":{"en":"Basic Unified PEAT Course — Equinor","pt":"Curso Básico Unificado do PEAT — Equinor","m":null,"h":"2h44min","mod":"On Line"},"PEATEQ.26":{"en":"PEAT Equinor – Continuing Module","pt":"PEAT Equinor - Módulo Continuado","m":null,"h":"2h","mod":"On Line"},"P.E.A.T.PBB":{"en":"PEAT — Workers’ Environmental Education Project — Basic Module — Petrobras","pt":"PEAT - Projeto de Educação Ambiental dos Trabalhadores — Módulo Básico — Petrobras","m":null,"h":"3h","mod":"On Line"},"PBCP.E.A.T":{"en":"PEAT — Workers’ Environmental Education Project — Continuing Module — Petrobras","pt":"PEAT - Projeto de Educação Ambiental dos Trabalhadores — Módulo Continuado — Petrobras","m":12,"h":"3h","mod":"On Line"},"PBCPEAT.D":{"en":"PEAT - Workers’ Environmental Education Project — Decommissioning Module — Petrobras","pt":"PEAT - Projeto de Educação Ambiental dos Trabalhadores — Módulo Descomissionamento — Petrobras","m":null,"h":"3h","mod":"On Line"},"PBC.O&G":{"en":"PETROBRAS – Oil and Gas Industry Workers’ Census","pt":"PETROBRAS - Censo dos Trabalhadores da Indústria de Petróleo e Gás","m":null,"h":"10m","mod":"On Line"},"GRO":{"en":"Offshore Waste Management Course — SCR","pt":"Curso de Gestão de Resíduos Offshore — SCR","m":36,"h":"4h","mod":"On Line"},"CIPN":{"en":"Intermediate Ship Protection Course – CIPN","pt":"Curso Intermediário de Proteção de Navio - CIPN","m":48,"h":"14h","mod":"Hybrid"},"CPPM":{"en":"Maritime Security Professionals Course - MSPC | Curso para Profissionais de Proteção Marítima - CPPM","pt":"","m":null,"h":"24h","mod":"Face to Face"},"CA-EBS":{"en":"Capacitação Inicial para Acionamento do Sistema de Respiração de Emergência com Ar Comprimido","pt":"Compressed Air Emergency Breathing System Initial Deployment Training","m":48,"h":"1h30","mod":"Face to Face"},"GUIND3":{"en":"Offshore Crane Operator — Stage 3 or Equivalent","pt":"Curso de Operador de Guindaste Offshore — Nível 3 ou Equivalente","m":24,"h":"16h","mod":"Face to Face"}};
const MODEC_FUNCOES=[{"dpt":"MR","en":"Cargo Operator","pt":"Operador De Carga","n":["Cargo Operator","Operador De Carga"],"c":{"CBSP":"R","CACI":"R","EPINR06":"R","N.R.12.T.":"R","M.M.P.Q.":"R","NR3316H":"R","NR338H":"R","NR34EST":"R","NR34ESTPER":"R","N.R.3.5.":"R","NR37MOVBAS":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","P.P.R.1.":"R","P.C.A.":"R12 / R13 / R15 / R16 / R17 / R18 / R19 / R20 / R21 / R22 / R23 / R25","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","ECOW3":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}},{"dpt":"MR","en":"Deck Operator","pt":"Operador de Servicos de Conves","n":["Deck Operator","Operador de Servicos de Conves"],"c":{"CBSP":"R","CACI":"R","M.C.I.A.":"R","EPINR06":"R","M.M.P.Q.":"R","NR32SHWHS":"R","NR3316H":"R","NR338H":"R","RESOP":"R","NR34OBS":"R","NR34AND":"R","N.R.3.5.":"R","NR37MOVBAS":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","P.P.R.1.":"R","P.C.A.":"R12 / R13 / R15 / R16 / R17 / R18 / R19 / R20 / R22 / R23 / R24 / R25","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}},{"dpt":"MR","en":"Able Seaman","pt":"Marinheiro De Conves","n":["Able Seaman","Marinheiro De Conves"],"c":{"CBSP":"R","1CESS":"R","TICB":"R","CERR":"R","M.C.I.A.":"R","EPINR06":"R","N.R.12.T.":"R","M.M.P.Q.":"R","NR32SHWHS":"R","NR3316H":"R","NR338H":"R","RESOP":"R","NR34OBS":"R","N.R.3.5.":"R","NR37MOVBAS":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","P.P.R.1.":"R","P.C.A.":"R12 / R13 / R15 / R16 / R17 / R18 / R19 / R20 / R22 / R23 / R24 / R25","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CIPN":"R9","CA-EBS":"R9"}},{"dpt":"MR","en":"Bosun","pt":"Mestre De Cabotagem","n":["Bosun","Boatswain","Mestre De Cabotagem"],"c":{"CBSP":"R","1CESS":"R","TICB":"R","CERR":"R","EPINR06":"R","M.M.P.Q.":"R","NR32SHWHS":"R","NR3316H":"R","NR338H":"R","RESOP":"R","NR34EST":"R","NR34ESTPER":"R","N.R.3.5.":"R","NR37MOVBAS":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","P.P.R.1.":"R","P.C.A.":"R12 / R13 / R15 / R16 / R17 / R18 / R19 / R20 / R22 / R23 / R24 / R25","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CIPN":"R9","CA-EBS":"R9"}},{"dpt":"MR","en":"Crane Operator","pt":"Operador De Guindaste","n":["Crane Operator","Operador De Guindaste"],"c":{"CBSP":"R","CACI":"R","M.C.I.A.":"R","EPINR06":"R","N.R.12.T.":"R","M.M.P.Q.":"R","N.R.3.5.":"R","NR37MOVBAS":"R","G.U.I.NDAR":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","P.P.R.1.":"R14","P.C.A.":"R13 / R14 / R15 / R16 / R17 / R18 / R19 / R20 / R23","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CIPN":"R9","CA-EBS":"R9","GUIND3":"M"}},{"dpt":"MR","en":"Assistant Crane Operator","pt":"Assistente De Operador De Guindaste","n":["Assistant Crane Operator","Assistente De Operador De Guindaste"],"c":{"CBSP":"R","CACI":"R","M.C.I.A.":"R","EPINR06":"R","N.R.12.T.":"R","M.M.P.Q.":"R","N.R.3.5.":"R","NR37MOVBAS":"R","G.U.I.NDAR":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","P.P.R.1.":"R14","P.C.A.":"R13 / R14 / R15 / R16 / R17 / R18 / R19 / R20 / R23","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CIPN":"R9","CA-EBS":"R9","GUIND3":"M"}},{"dpt":"MR","en":"Cargo Supervisor","pt":"Supervisor De Carga","n":["Cargo Supervisor","Supervisor De Carga"],"c":{"CBSP":"R","CACI":"R1","1CESS":"R","TICB":"R","CERR":"R","1GMDSS":"R","EPINR06":"R","N.R.12.T.":"R","NR1340H":"R1","M.M.P.Q.":"R","NR3340H":"R","NR338H":"R","NR34EST":"R","NR34ESTPER":"R","N.R.3.5.":"R","NR37MOVBAS":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","P.C.A.":"R15 / R17 / R18 / R20","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","ECOW3":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}},{"dpt":"MR","en":"Marine Superintendent","pt":"Superintendente De Marinha","n":["Marine Superintendent","Superintendente De Marinha"],"c":{"CBSP":"R","1CESS":"R","TICB":"R","CERR":"R","1GMDSS":"R","MEMIR":"R","EPINR06":"R","M.M.P.Q.":"R","NR3340H":"R","NR338H":"R","NR34EST":"R","NR34ESTPER":"R","N.R.3.5.":"R","NR37MOVBAS":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","P.C.A.":"R15","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","ECOW3":"R","ECOW4":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CPPM":"R9","CA-EBS":"R9"}},{"dpt":"MR","en":"Cargo Technician","pt":"Tecnico De Carga","n":["Cargo Technician","Tecnico De Carga"],"c":{"CBSP":"R","1CESS":"R","TICB":"R","CERR":"R","1GMDSS":"R","EPINR06":"R","N.R.12.T.":"R","NR1340H":"R1","M.M.P.Q.":"R","NR32SHWHS":"R","NR3340H":"R","NR338H":"R","NR34EST":"R","NR34ESTPER":"R","N.R.3.5.":"R","NR37MOVBAS":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","P.P.R.1.":"R13 / R14 / R15 / R16 / R17 / R18 / R19 / R20 / R21 / R22 / R23 / R24 / R25","P.C.A.":"R15 / R19 / R20","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","ECOW3":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}},{"dpt":"AD","en":"Nurse","pt":"Enfermeiro Do Trabalho","n":["Nurse","Enfermeiro Do Trabalho"],"c":{"CBSP":"R","ITLS":"R","ACLS":"R","EPINR06":"R","M.M.P.Q.":"R","NR32SHWHS":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","T.H.U.E.T.":"R","ECOW1":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CIPN":"R9","CA-EBS":"R9"}},{"dpt":"AD","en":"Offshore Occupational Doctor","pt":"Médico Do Trabalho Offshore","n":["Offshore Occupational Doctor","Médico Do Trabalho Offshore"],"c":{"CBSP":"R","ITLS":"R","ACLS":"R","EPINR06":"R","M.M.P.Q.":"R","NR32SHWHS":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","T.H.U.E.T.":"R","ECOW1":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}},{"dpt":"AD","en":"OIM","pt":"Gerente De Instalacao Offshore","n":["OIM","Gerente De Instalacao Offshore"],"c":{"CBSP":"R","C.P.S.O.":"R","CACI":"R","1CESS":"R","TICB":"R","CERR":"R","MEMIR":"R","OIM CE":"R","EPINR06":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","P.C.A.":"R15","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","ECOW3":"R","ECOW4":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}},{"dpt":"AD","en":"Radio Operator","pt":"Radio Operador","n":["Radio Operator","Radio Operador"],"c":{"CBSP":"R","1GMDSS":"R","EPINR06":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","CNS014":"R","T.H.U.E.T.":"R","ECOW1":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}},{"dpt":"HS","en":"HSEQ Offshore Coordinator","pt":"Coordenador De HSEQ Offshore","n":["HSEQ Offshore Coordinator","Coordenador De HSEQ Offshore"],"c":{"CBSP":"R","C.P.S.O.":"R","M.C.I.A.":"R","TAAPIC12":"M","TAAPPC12":"M","AVSECB":"M","AVSECR":"M","EPINR06":"R","NR10EX":"R","N.R.12.T.":"R","M.M.P.Q.":"R","NR3340H":"R","NR338H":"R","RESGLID":"R","N.R.3.5.":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5/R7","R.I.T.":"R","RRPM":"R6","P.P.R.1.":"R14","P.C.A.":"R13 / R17 / R18 / R21 / R22 / R23","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","ECOW3":"R","ECOW4":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}},{"dpt":"HS","en":"Safety Technician","pt":"Tecnico De Seguranca Do Trabalho","n":["Safety Technician","Tecnico De Seguranca Do Trabalho"],"c":{"CBSP":"R","C.P.S.O.":"R","M.C.I.A.":"R","TAAPIC12":"M","TAAPPC12":"M","AVSECB":"M","AVSECR":"M","EPINR06":"R","NR10EX":"R","N.R.12.T.":"R","M.M.P.Q.":"R","NR3340H":"R","NR338H":"R","RESGLID":"R","N.R.3.5.":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5/R7","R.I.T.":"R","RRPM":"R6","P.P.R.1.":"R14","P.C.A.":"R12 / R13 / R14 / R15 / R16 / R17 / R18 / R21 / R22 / R23","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","ECOW3":"R","ECOW4":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}},{"dpt":"PD","en":"Control Room Operator","pt":"Operador De Sala De Controle","n":["Control Room Operator","Operador De Sala De Controle"],"c":{"CBSP":"R","EPINR06":"R","NR1340H":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","P.C.A.":"R13 / R15","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}},{"dpt":"PD","en":"Offshore Chemistry","pt":"Quimico","n":["Offshore Chemistry","Quimico"],"c":{"CBSP":"R","EPINR06":"R","M.M.P.Q.":"R","N.R.3.5.":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","P.P.R.1.":"R25","P.C.A.":"R20 / R24 / R25","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}},{"dpt":"PD","en":"Production Operator","pt":"Operador De Producao","n":["Production Operator","Operador De Producao"],"c":{"CBSP":"R","CACI":"R","EPINR06":"R","NR10EX":"R","N.R.12.T.":"R","NR1340H":"R","M.M.P.Q.":"R","NR3316H":"R","NR338H":"R","N.R.3.5.":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","P.P.R.1.":"R13 / R14 / R15 / R16 / R17 / R18 / R19 / R20 / R21 / R22 / R24 / R25","P.C.A.":"R13 / R14 / R15 / R16 / R17 / R18 / R19 / R20 / R21 / R22 / R23 / R24","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","ECOW3":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}},{"dpt":"PD","en":"Production Operator Trainee","pt":"Operador De Producao Trainee","n":["Production Operator Trainee","Operador De Producao Trainee"],"c":{"CBSP":"R","EPINR06":"R","NR10EX":"R","N.R.12.T.":"R","NR1340H":"R","M.M.P.Q.":"R","NR3316H":"R","NR338H":"R","N.R.3.5.":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","P.P.R.1.":"R13 / R15 / R16 / R17 / R18 / R19 / R20 / R21 / R22 / R24 / R25","P.C.A.":"R15 / R16 / R17 / R18 / R19 / R20 / R21 / R22 / R23 / R24","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","ECOW3":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}},{"dpt":"PD","en":"Production Operator Lead","pt":"Operador De Producao Lider","n":["Production Operator Lead","Operador De Producao Lider"],"c":{"CBSP":"R","CACI":"R","EPINR06":"R","NR10EX":"R","N.R.12.T.":"R","NR1340H":"R","M.M.P.Q.":"R","NR3340H":"R","NR338H":"R","N.R.3.5.":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","P.P.R.1.":"R13 / R14 / R15 / R16 / R17 / R18 / R19 / R20 / R21 / R22 / R24 / R25","P.C.A.":"R13 / R14 / R15 / R16 / R17 / R18 / R19 / R20 / R21 / R22 / R23 / R24","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","ECOW3":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}},{"dpt":"PD","en":"Production Supervisor","pt":"Supervisor De Producao","n":["Production Supervisor","Supervisor De Producao"],"c":{"CBSP":"R","CACI":"R","EPINR06":"R","NR10EX":"R","N.R.12.T.":"R","NR1340H":"R","M.M.P.Q.":"R","NR3340H":"R","NR338H":"R","N.R.3.5.":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","P.C.A.":"R13 / R14 / R15 / R16 / R17 / R18","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","ECOW3":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CIPN":"R9","CA-EBS":"R9"}},{"dpt":"PD","en":"Production Superintendent","pt":"Superintendente De Producao","n":["Production Superintendent","Superintendente De Producao"],"c":{"CBSP":"R","MEMIR":"R","EPINR06":"R","NR10EX":"R","N.R.12.T.":"R","NR1340H":"R","M.M.P.Q.":"R","NR3340H":"R","NR338H":"R","N.R.3.5.":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","P.C.A.":"R15","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","ECOW3":"R","ECOW4":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}},{"dpt":"PD","en":"Offshore Process Engineer","pt":"Engenheiro De Processos Offshore","n":["Offshore Process Engineer","Engenheiro De Processos Offshore"],"c":{"CBSP":"R","M.C.I.A.":"R1","EPINR06":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}},{"dpt":"PD","en":"Laboratory Technician","pt":"Tecnico De Laboratorio","n":["Laboratory Technician","Tecnico De Laboratorio"],"c":{"CBSP":"R","C.P.S.O.":"R","EPINR06":"R","M.M.P.Q.":"R","N.R.3.5.":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","P.P.R.1.":"R","P.C.A.":"R12 / R14 / R16 / R17 / R18 / R19 / R20 / R22 / R24 / R25","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}},{"dpt":"MT","en":"Planner","pt":"Analista de Planejamento","n":["Planner","Planner Analyst","Analista de Planejamento"],"c":{"CBSP":"R","M.C.I.A.":"R","EPINR06":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","P.P.R.1.":"R14","T.H.U.E.T.":"R","ECOW1":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}},{"dpt":"MT","en":"Offshore Planning Engineer","pt":"Engenheiro De Planejamento Offshore","n":["Offshore Planning Engineer","Engenheiro De Planejamento Offshore"],"c":{"CBSP":"R","EPINR06":"R","N.R.3.5.":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","T.H.U.E.T.":"R","ECOW1":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}},{"dpt":"MT","en":"Storekeeper","pt":"Almoxarife","n":["Storekeeper","Almoxarife"],"c":{"CBSP":"R","M.C.I.A.":"R","EPINR06":"R","M.M.P.Q.":"R","NR32SHWHS":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","P.P.R.1.":"R14","P.C.A.":"R16 / R17 / R18 / R20 / R22","T.H.U.E.T.":"R","ECOW1":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","GRO":"R11","CA-EBS":"R9"}},{"dpt":"MT","en":"Offshore Materials Logistics Supervisor","pt":"Supervisor De Logistica De Materiais Offshore","n":["Offshore Materials Logistics Supervisor","Supervisor De Logistica De Materiais Offshore"],"c":{"CBSP":"R","M.C.I.A.":"R","EPINR06":"R","M.M.P.Q.":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","P.P.R.1.":"R14","P.C.A.":"R16 / R17 / R18 / R20 / R22","T.H.U.E.T.":"R","ECOW1":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","GRO":"R11","CA-EBS":"R9"}},{"dpt":"MT","en":"Instrumentation And Control Supervisor","pt":"Supervisor Instrumentacao E Controle","n":["Instrumentation And Control Supervisor","Supervisor Instrumentacao E Controle"],"c":{"CBSP":"R","EPINR06":"R","NR10B40H":"R","NR10REC":"R","NR10EX":"R","N.R.12.T.":"R","NR3340H":"R","NR338H":"R","N.R.3.5.":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","P.C.A.":"R12 / R15 / R16 / R17 / R21","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","ECOW3":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}},{"dpt":"MT","en":"Mechanical Supervisor (Mechanical Lead)","pt":"Supervisor De Mecanica","n":["Mechanical Supervisor (Mechanical Lead)","Supervisor De Mecanica"],"c":{"CBSP":"R","EPINR06":"R","NR10EX":"R","N.R.12.T.":"R","M.M.P.Q.":"R","NR3340H":"R","NR338H":"R","NR34EST":"R","NR34ESTPER":"R","NR34TRABQUE":"R","NR34OBS":"R","N.R.3.5.":"R","NR37MOVBAS":"R1","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","P.C.A.":"R12 / R13 / R14 / R15 / R16 / R17 / R18 / R21 / R23","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","ECOW3":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}},{"dpt":"MT","en":"Boiler & Utility Operator","pt":"Operador De Caldeira E Utilidades","n":["Boiler & Utility Operator","Operador De Caldeira E Utilidades"],"c":{"CBSP":"R","CACI":"R","M.C.I.A.":"R1","EPINR06":"R","N.R.12.T.":"R","NR1340H":"R","NR13CAL":"R","M.M.P.Q.":"R","NR32SHWHS":"R","NR3316H":"R","NR338H":"R","NR34EST":"R","NR34ESTPER":"R","NR34TRABQUE":"R","NR34OBS":"R","N.R.3.5.":"R","NR37MOVBAS":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","P.P.R.1.":"R","P.C.A.":"R12 / R13 / R15 / R16 / R17 / R18 / R19 / R20 / R21 / R22 / R23 / R24 / R25","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","ECOW3":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}},{"dpt":"MT","en":"Engine Room Supervisor","pt":"Sup De Praca De Maquina","n":["Engine Room Supervisor","Sup De Praca De Maquina"],"c":{"CBSP":"R","CACI":"R","1CESS":"R4","EPINR06":"R","NR10EX":"R","N.R.12.T.":"R","NR1340H":"R","NR13CAL":"R","M.M.P.Q.":"R","NR32SHWHS":"R","NR3340H":"R","NR338H":"R","NR34TRABQUE":"R","N.R.3.5.":"R","NR37MOVBAS":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","P.C.A.":"R12 / R14 / R15 / R16 / R17 / R18 / R21 / R23","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","ECOW3":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CIPN":"R9","CA-EBS":"R9"}},{"dpt":"MT","en":"Maintenance Superintendent","pt":"Superintendente De Manutencao","n":["Maintenance Superintendent","Superintendente De Manutencao"],"c":{"CBSP":"R","C.P.S.O.":"R","CACI":"R","MEMIR":"R","EPINR06":"R","NR10EX":"R","N.R.12.T.":"R","NR1340H":"R","NR3340H":"R","NR338H":"R","NR34EST":"R","NR34ESTPER":"R","N.R.3.5.":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","P.C.A.":"R15","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","ECOW3":"R","ECOW4":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}},{"dpt":"MT","en":"Control System Technician","pt":"Tecnico De Controle De Sistema","n":["Control System Technician","Tecnico De Controle De Sistema"],"c":{"CBSP":"R","EPINR06":"R","NR10B40H":"R","NR10REC":"R","NR10EX":"R","N.R.12.T.":"R","NR3316H":"R","NR338H":"R","N.R.3.5.":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","P.C.A.":"R12 / R13 / R15 / R16 / R20","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}},{"dpt":"MT","en":"Electrical Technician","pt":"Tecnico De Eletrica","n":["Electrical Technician","Tecnico De Eletrica"],"c":{"CBSP":"R","CACI":"R","1CESS":"R","TICB":"R","CERR":"R","M.C.I.A.":"R","EPINR06":"R","NR10B40H":"R","NR10REC":"R","NR10EX":"R","N.R.12.T.":"R","NR3316H":"R","NR338H":"R","N.R.3.5.":"R","NR37SEP":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","P.C.A.":"R12 / R13 / R14 / R16 / R17 / R18 / R19 / R20 / R21 / R22 / R23 / R24 / R25","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","ECOW3":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}},{"dpt":"MT","en":"Electrical Supervisor (RPE)","pt":"Supervisor De Eletrica","n":["Electrical Supervisor (RPE)","Supervisor De Eletrica"],"c":{"CBSP":"R","CACI":"R1","EPINR06":"R","NR10B40H":"R","NR10REC":"R","NR10EX":"R","N.R.12.T.":"R","NR3340H":"R","NR338H":"R","N.R.3.5.":"R","NR37SEP":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","P.C.A.":"R12 / R15 / R16 / R17 / R21","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","ECOW3":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}},{"dpt":"MT","en":"Instrument Technician (Instrument Assistant)","pt":"Tecnico De Instrumentacao","n":["Instrument Technician (Instrument Assistant)","Tecnico De Instrumentacao"],"c":{"CBSP":"R","C.P.S.O.":"R","CACI":"R","M.C.I.A.":"R","EPINR06":"R","NR10B40H":"R","NR10REC":"R","NR10EX":"R","N.R.12.T.":"R","NR3316H":"R","NR338H":"R","N.R.3.5.":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","P.P.R.1.":"R14","P.C.A.":"R13 / R14 / R15 / R16 / R17 / R18 / R19 / R20 / R21 / R23","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","ECOW3":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}},{"dpt":"MT","en":"Instrumentation Supervisor","pt":"Supervisor De Instrumentacao","n":["Instrumentation Supervisor","Supervisor De Instrumentacao"],"c":{"CBSP":"R","EPINR06":"R","NR10B40H":"R","NR10REC":"R","NR10EX":"R","N.R.12.T.":"R","NR3340H":"R","NR338H":"R","N.R.3.5.":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","ECOW3":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}},{"dpt":"MT","en":"Metering Technician","pt":"Tecnico De Medicao","n":["Metering Technician","Tecnico De Medicao"],"c":{"CBSP":"R","C.P.S.O.":"R","EPINR06":"R","NR10B40H":"R","NR10REC":"R","NR10EX":"R","N.R.12.T.":"R","NR3316H":"R","NR338H":"R","N.R.3.5.":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","P.P.R.1.":"R14","P.C.A.":"R13 / R14 / R15 / R16 / R17 / R18 / R19 / R20 / R21 / R22 / R23","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","ECOW3":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}},{"dpt":"MT","en":"Mechanical Technician","pt":"Tecnico De Mecanica","n":["Mechanical Technician","Tecnico De Mecanica"],"c":{"CBSP":"R","CACI":"R","1CESS":"R","TICB":"R","CERR":"R","M.C.I.A.":"R","EPINR06":"R","NR10EX":"R","N.R.12.T.":"R","M.M.P.Q.":"R","NR3316H":"R","NR338H":"R","NR34EST":"R","NR34ESTPER":"R","NR34TRABQUE":"R","NR34OBS":"R","N.R.3.5.":"R","NR37MOVBAS":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","P.P.R.1.":"R12 / R13 / R14 / R15 / R16 / R18 / R19 / R20 / R21 / R22 / R23 / R24 / R25","P.C.A.":"R13 / R14 / R15 / R16 / R17 / R18 / R19 / R20 / R21 / R22 / R23 / R24 / R25","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","ECOW3":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}},{"dpt":"MT","en":"Planning Assistant","pt":"Assistente De Planejamento","n":["Planning Assistant","Assistente De Planejamento"],"c":{"CBSP":"R","M.C.I.A.":"R","EPINR06":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","T.H.U.E.T.":"R","ECOW1":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}},{"dpt":"MT","en":"Static Equipment Integrity Technician","pt":"Tecnico De Integridade De Equipamentos Estaticos","n":["Static Equipment Integrity Technician","Tecnico De Integridade De Equipamentos Estaticos"],"c":{"CBSP":"R","C.P.S.O.":"R","EPINR06":"R","NR3316H":"R","NR338H":"R","NR34EST":"R","NR34ESTPER":"R","N.R.3.5.":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","P.P.R.1.":"R19 / R20 / R21 / R23 / R25","P.C.A.":"R15 / R22 / R23","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}},{"dpt":"MT","en":"Static Equipment Integrity Supervisor","pt":"Supervisor De Integridade De Equipamentos Estaticos","n":["Static Equipment Integrity Supervisor","Supervisor De Integridade De Equipamentos Estaticos"],"c":{"CBSP":"R","EPINR06":"R","NR3340H":"R","NR338H":"R","N.R.3.5.":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","P.P.R.1.":"R19 / R20 / R21 / R23 / R25","P.C.A.":"R15 / R22 / R23","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}},{"dpt":"OT","en":"Integrity Supervisor","pt":"Supervisor De Integridade","n":["Integrity Supervisor","Supervisor De Integridade"],"c":{"CBSP":"R","EPINR06":"R","NR3340H":"R","NR338H":"R","N.R.3.5.":"R","NR37MOVBAS":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","P.P.R.1.":"R19 / R20 / R21 / R23 / R25","P.C.A.":"R15 / R22 / R23","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","ECOW3":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}},{"dpt":"MT","en":"Oiler","pt":"Marinheiro De Maquinas","n":["Oiler","Marinheiro De Maquinas"],"c":{"CBSP":"R","EPINR06":"R","N.R.12.T.":"R","M.M.P.Q.":"R","NR32SHWHS":"R","NR3316H":"R","NR338H":"R","N.R.3.5.":"R","NR37MOVBAS":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","T.H.U.E.T.":"R","ECOW1":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}},{"dpt":"MT","en":"Painting Superintendent","pt":"Superintendente de Pintura","n":["Painting Superintendent","Superintendente de Pintura"],"c":{"CBSP":"R","EPINR06":"R","NR3340H":"R","N.R.3.5.":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}},{"dpt":"MT","en":"Lead Painting Superintendet","pt":"Superintendente de Pintura Lider","n":["Lead Painting Superintendet","Superintendente de Pintura Lider"],"c":{"CBSP":"R","EPINR06":"R","NR3340H":"R","N.R.3.5.":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}},{"dpt":"MT","en":"Painting Supervisor","pt":"Supervisor De Pintura","n":["Painting Supervisor","Supervisor De Pintura"],"c":{"CBSP":"R","EPINR06":"R","NR3316H":"R","NR338H":"R","N.R.3.5.":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}},{"dpt":"MT","en":"PSV Mechanic","pt":"Mecanico De PSV","n":["PSV Mechanic","Mecanico De PSV"],"c":{"CBSP":"R","EPINR06":"R","NR10EX":"R","N.R.12.T.":"R","NR34EST":"R","NR34ESTPER":"R","N.R.3.5.":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","P.P.R.1.":"R23 / R24 / R25","P.C.A.":"R21 / R22 / R23 / R24","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}},{"dpt":"OT","en":"Offshore Manufacturing Inspector","pt":"Inspetor De Fabricacao Offshore","n":["Offshore Manufacturing Inspector","Inspetor De Fabricacao Offshore"],"c":{"CBSP":"R","EPINR06":"R","NR3316H":"R","NR338H":"R","N.R.3.5.":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}},{"dpt":"OT","en":"Offshore Structure Supervirsor","pt":"Supervisor De Estrutura","n":["Offshore Structure Supervirsor","Supervisor De Estrutura"],"c":{"CBSP":"R","EPINR06":"R","NR3340H":"R","NR338H":"R","N.R.3.5.":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}},{"dpt":"OT","en":"Projects Superintendent","pt":"Superintendente De Projetos","n":["Projects Superintendent","Superintendente De Projetos"],"c":{"CBSP":"R","EPINR06":"R","NR3340H":"R","NR338H":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}},{"dpt":"OT","en":"Offshore Execution Supervisor","pt":"Supervisor De Execucao Offshore","n":["Offshore Execution Supervisor","Supervisor De Execucao Offshore"],"c":{"CBSP":"R","EPINR06":"R","NR3340H":"R","NR338H":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}},{"dpt":"OT","en":"Commissioning Manager","pt":"Gerente De Comissionamento","n":["Commissioning Manager","Gerente De Comissionamento"],"c":{"CBSP":"R","EPINR06":"R","NR3340H":"R","NR338H":"R","N.R.3.5.":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}},{"dpt":"OT","en":"Offshore Mechanical Commissioning Lead","pt":"Lider De Comissionamento Mecanico Offshore","n":["Offshore Mechanical Commissioning Lead","Lider De Comissionamento Mecanico Offshore"],"c":{"CBSP":"R","EPINR06":"R","NR3340H":"R","NR338H":"R","N.R.3.5.":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}},{"dpt":"OT","en":"Commissioning Supervisor","pt":"Supervisor De Comissionamento","n":["Commissioning Supervisor","Supervisor De Comissionamento"],"c":{"CBSP":"R","EPINR06":"R","NR3340H":"R","NR338H":"R","N.R.3.5.":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}},{"dpt":"OT","en":"Integrity Maintenance Supervisor","pt":"Supervisor De Manutencao Da Integridade","n":["Integrity Maintenance Supervisor","Supervisor De Manutencao Da Integridade"],"c":{"CBSP":"R","EPINR06":"R","NR3340H":"R","NR338H":"R","N.R.3.5.":"R","N.R.3.7.BT":"R","3.7.T.BR":"R","3.7.N.R.AT":"R","NR37AVAREF":"R","NR37AVAPRA":"R","I.O.E.":"R5","T.H.U.E.T.":"R","ECOW1":"R","ECOW2":"R","1RDG":"R3","AIP":"R10","IMO MSC":"R8","EQNR":"R9","PEATEQ.26":"R26","P.E.A.T.PBB":"R10","PBCP.E.A.T":"R10","PBCPEAT.D":"R8","PBC.O&G":"R10","CA-EBS":"R9"}}];
// Condições da aba General da SBM (certificados marcados X que dependem do cliente final da unidade)
const SBM_GERAL_COND={
  GOLDEN_RULES:{charterer:'petrobras',txt:'somente unidades que operam para a Petrobras'},
  CA_EBS:{charterer:'shell',txt:'somente unidades que operam para a Shell'},
  NR37_ADV:{txt:'somente quem entra na área operacional (atividades de operação, manutenção ou integridade, ou resposta a emergências)'}
};
// Onde a matriz do cliente diverge da validade padrão do código (VALIDADE_CERT), vale a do cliente
const VALIDADE_CLIENTE={MODEC:{'CA-EBS':4*365}};
const CLIENTES_VALIDOS=['SBM','MODEC','CHEC','AGUAS_AZUIS'];
const NOME_CLIENTE={SBM:'SBM Offshore',MODEC:'MODEC Offshore',CHEC:'CHEC Dredging (SDC)',AGUAS_AZUIS:'Consórcio Águas Azuis — Projeto Fragatas Tamandaré'};
const contextoCampanha={};
// Siglas e apelidos → função da matriz (nome em inglês da planilha). t = texto livre; cs = sigla em MAIÚSCULAS (case-sensitive)
const ALIAS_SBM={
  'Cargo Supervisor':{t:['supervisor de carga','sup carg','ballast control operator'],cs:['BCO']},
  'Cargo Operator':{t:['pumpman','bombeador','operador de carga'],cs:['BBD']},
  'GP Foreman':{t:['mestre de cabotagem','contramestre','bosun','boatswain'],cs:['MCB','CTR']},
  'GP Operator AB':{t:['marinheiro de conves','marinheiro','able seaman'],cs:['MNC']},
  'GP Operator':{t:['homem de area'],cs:['HA']},
  'Crane Driver':{t:['operador de guindaste','guindasteiro','crane operator'],cs:['OGD']},
  'Radio Operator':{t:['operador de radio','radio operador'],cs:['ROP']},
  'Safety Officer':{t:['tecnico de seguranca'],cs:['TST']},
  'Assistant Safety Officer':{t:['assistente de seguranca','assistente de tecnico de seguranca']},
  'Maintenance Operator':{t:['segundo oficial de maquinas','2 oficial de maquinas','operador de manutencao'],cs:['2OM']},
  'Laboratory Technician':{t:['tecnico de laboratorio','tec lab']},
  'Store Keeper':{t:['almoxarife']},
  'Assistant Store Keeper':{t:['assistente de almoxarife']}
};
const ALIAS_MODEC={
  'Cargo Supervisor':{t:['supervisor de carga','sup carg'],cs:['BCO']},
  'Cargo Operator':{t:['pumpman','bombeador','operador de carga'],cs:['BBD']},
  'Bosun':{t:['mestre de cabotagem','contramestre','boatswain'],cs:['MCB','CTR']},
  'Able Seaman':{t:['marinheiro de conves'],cs:['MNC']},
  'Crane Operator':{t:['operador de guindaste','guindasteiro'],cs:['OGD']},
  'Radio Operator':{t:['operador de radio','radio operador'],cs:['ROP']},
  'Safety Technician':{t:['tecnico de seguranca'],cs:['TST']},
  'Boiler & Utility Operator':{t:['operador de caldeira'],cs:['OPC']},
  'Storekeeper':{t:['almoxarife']},
  'Nurse':{t:['enfermeiro','enfermeira','enfermagem']}
};
// ── Classificação (mesmas 5 categorias da SBM, valem para a MODEC) ───────────
function classificarCert(nome){
  const s=(nome||'').toUpperCase();
  if(/\bCBSP\b|\bBST\b|PLATFORM BASIC SAFETY/.test(s)) return 'ELIM_SEMPRE';
  if(/THUET|\bHUET\b/.test(s)) return 'ELIM_SEMPRE';
  if(/CA-?EBS|COMPRESSED AIR EMERGENCY|SISTEMA DE RESPIRA.{1,3}O DE EMERG/.test(s)) return 'ELIM_SEMPRE';
  if(/GMDSS/.test(s)) return 'ELIM_SOLICITADO';
  if(/NR[ -]?10\b|NR10/.test(s)) return 'CRITICO';
  if(/NR[ -]?13\b|NR13|PRESSURE VESSEL|BOILER|CALDEIRA/.test(s)) return 'CRITICO';
  if(/SCAFFOLDING INSPECTION|INSPE.{1,3}O DE ANDAIME/.test(s)) return 'CRITICO';
  if(/LEAK TEST|TIGHTNESS TEST|ESTANQUEIDADE/.test(s)) return 'CRITICO';
  if(/ADVANCED FIRE|COMBATE A INC.NDIO AVAN|\bAFF\b|\bCACI\b/.test(s)) return 'CRITICO';
  if(/ADVANCED (TRAINING|TANKER|CARGO)|AVAN.ADO/.test(s)&&/TANKER|PETROLEIRO/.test(s)) return 'CRITICO';
  if(/NR[ -]?37/.test(s)&&!/CARGO HANDLING|CRANE|HIGH-VOLTAGE|FOOD|CIPLAT|IONIZING|GUINDASTE|ALIMENT|RADIA|MOVIMENTA/.test(s)&&/(BASIC|ADVANCED|B.SICO|AVAN.ADO|OIL PLATFORMS)/.test(s)) return 'CRITICO';
  if(/NR[ -]?33|CONFINED SPACE|ESPA.O CONFINADO|NR[ -]?35|WORKING AT HEIGHT|TRABALHO EM ALTURA/.test(s)) return 'LEVE';
  return 'PADRAO';
}
const ROTULO_TIER={
  ELIM_SEMPRE:'ELIMINATÓRIOS (sem eles o candidato não embarca)',
  ELIM_SOLICITADO:'ELIMINATÓRIOS porque a matriz exige para esta função',
  CRITICO:'CRÍTICOS — a Hunters NÃO fornece: avisar com urgência que o candidato precisa providenciar por conta própria',
  LEVE:'LEVES — a Hunters fornece o curso: tranquilizar o candidato',
  PADRAO:'PADRÃO — pendências comuns, NÃO eliminatórias'
};
const ORDEM_TIER=['ELIM_SEMPRE','ELIM_SOLICITADO','CRITICO','LEVE','PADRAO'];
// ── Detecção de cliente / unidade / função ───────────────────────────────────
function _norm(s){return (s||'').toString().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g,'').replace(/[^a-z0-9]+/g,' ').trim();}
function clientePadrao(){const c=(process.env.CLIENTE_PADRAO||'').toUpperCase();return CLIENTES_VALIDOS.includes(c)?c:null;}
function detectarCliente(texto){
  const t=_norm(texto);
  const achados=[];
  if(/\bsbm\b/.test(t)) achados.push('SBM');
  if(/\bmodec\b/.test(t)) achados.push('MODEC');
  if(/\b(chec|sdc|dredging)\b/.test(t)) achados.push('CHEC');
  if(/\b(aguas azuis|fragatas?|tamandare)\b/.test(t)) achados.push('AGUAS_AZUIS');
  return achados.length===1?achados[0]:null;
}
function detectarUnidade(texto){
  const t=' '+_norm(texto)+' ';
  const mv=t.match(/ mv ?(\d{2}) /);
  if(mv) return 'MV'+mv[1];
  if(/ bacalhau /.test(t)) return 'BACALHAU';
  if(/ raia /.test(t)) return 'RAIA';
  if(/ gato do mato /.test(t)) return 'GATO DO MATO';
  if(/ talent pool /.test(t)) return 'TALENT POOL';
  if(/ fso /.test(t)) return 'FSO';
  return null;
}
function detectarCharterer(texto){
  const t=_norm(texto);
  const p=/\bpetrobras\b/.test(t), e=/\bequinor\b/.test(t), s=/\bshell\b/.test(t);
  if(p&&!e&&!s) return 'petrobras';
  if(e&&!p&&!s) return 'equinor';
  if(s&&!p&&!e) return 'shell';
  return null;
}
const _cacheIdx={};
function _indice(cliente){
  if(_cacheIdx[cliente]) return _cacheIdx[cliente];
  const itens=[];
  const add=(tipo,idx,f,aliases)=>{
    const nomes=new Map(); // nome normalizado → true se é o nome completo (não a versão sem parênteses)
    (f.n||[f.en,f.pt]).forEach(n=>{
      const x=_norm(n); if(x.length>=5) nomes.set(x,true);
      const y=_norm(n.replace(/\(.*?\)/g,'')); if(y.length>=5&&!nomes.has(y)) nomes.set(y,false);
    });
    const a=aliases[f.en]||{};
    (a.t||[]).forEach(v=>nomes.set(_norm(v),true));
    itens.push({tipo,idx,nomes:[...nomes],cs:a.cs||[]});
  };
  if(cliente==='SBM'){
    SBM_CREW.forEach((f,i)=>add('crew',i,f,ALIAS_SBM));
    SBM_GERAL.forEach((f,i)=>add('geral',i,f,ALIAS_SBM));
  } else if(cliente==='MODEC'){
    MODEC_FUNCOES.forEach((f,i)=>add('modec',i,f,ALIAS_MODEC));
  }
  _cacheIdx[cliente]=itens;
  return itens;
}
function detectarFuncao(texto,cliente){
  if(!cliente) return null;
  const t=' '+_norm(texto)+' ';
  let melhor=null,empate=false;
  for(const it of _indice(cliente)){
    let score=0;
    for(const [n,exato] of it.nomes){if(t.includes(' '+n+' ')) score=Math.max(score,n.length*2+(exato?1:0));}
    for(const c of it.cs){if(new RegExp('\\b'+c+'\\b').test(texto||'')) score=Math.max(score,(c.length+3)*2+1);}
    if(!score) continue;
    if(!melhor||score>melhor.score){melhor={tipo:it.tipo,idx:it.idx,score};empate=false;}
    else if(score===melhor.score&&it.tipo===melhor.tipo) empate=true;
  }
  return melhor&&!empate?{tipo:melhor.tipo,idx:melhor.idx}:null;
}
function _registroFuncao(ref){
  if(!ref) return null;
  return ref.tipo==='crew'?SBM_CREW[ref.idx]:ref.tipo==='geral'?SBM_GERAL[ref.idx]:MODEC_FUNCOES[ref.idx];
}
// Contexto vindo da campanha (mensagem enviada pelo próprio número da Hunters)
function registrarContextoCampanha(telefone,texto){
  if(!telefone||!texto) return;
  const cc=contextoCampanha[telefone]=contextoCampanha[telefone]||{};
  const cli=detectarCliente(texto); if(cli) cc.cliente=cli;
  const un=detectarUnidade(texto); if(un) cc.unidade=un;
  const ch=detectarCharterer(texto); if(ch) cc.charterer=ch;
  if(/descomission/i.test(texto)) cc.decom=true;
  console.log('CONTEXTO_CAMPANHA',telefone,JSON.stringify(cc));
}
function atualizarContexto(conv,texto,telefone){
  const ctx=conv.ctx=conv.ctx||{};
  const cc=contextoCampanha[telefone];
  if(cc){['cliente','unidade','charterer','decom'].forEach(k=>{if(cc[k]!=null){ctx[k]=cc[k];ctx[k+'F']='campanha';}});}
  const t=texto||'';
  if(t&&!t.startsWith('[')){
    if(ctx.clienteF!=='campanha'){const c=detectarCliente(t);if(c){ctx.cliente=c;ctx.clienteF='candidato';}}
    if(ctx.unidadeF!=='campanha'){const u=detectarUnidade(t);if(u){ctx.unidade=u;ctx.unidadeF='candidato';}}
  }
  const cli=ctx.cliente||clientePadrao();
  if(ctx.func&&ctx.funcCli!==cli) ctx.func=null;
  if(t&&!t.startsWith('[')&&(cli==='SBM'||cli==='MODEC')){
    const f=detectarFuncao(t,cli);
    if(f&&(!ctx.func||/fun[cç][aã]o|vaga|sou |trabalho como|atuo como/i.test(t))){ctx.func=f;ctx.funcCli=cli;}
    else if(!f&&!ctx.func&&t.length>3) console.log('FUNCAO_NAO_IDENTIFICADA',cli,JSON.stringify(t.substring(0,120)));
  }
  conv.estado.cliente=cli||null;
  conv.estado.unidade=ctx.unidade||null;
  const reg=_registroFuncao(ctx.func);
  if(reg&&!conv.estado.funcao) conv.estado.funcao=reg.pt||reg.en;
}
// ── Avaliação das exigências da MODEC por unidade ────────────────────────────
const MODEC_COND_TXT={
  1:'somente na unidade FSO e no Talent Pool',2:'somente MV20, MV33 e Bacalhau (radioproteção)',3:'somente unidades Petrobras',
  4:'somente empregados brasileiros',5:'somente MV20 (radioproteção)',6:'somente MV33, Bacalhau e Raia (medidor nuclear)',
  7:'somente MV15 a MV32 (radioproteção)',8:'somente unidades em descomissionamento',9:'somente tripulação MODEC dos FPSOs Bacalhau, Raia e Gato do Mato',
  10:'somente unidades afretadas pela Petrobras',11:'somente MV24 e Talent Pool',26:'somente unidades afretadas pela Equinor'
};
const MODEC_UNIDADE_N={12:'MV15',13:'MV18',14:'MV20',15:'MV22',16:'MV23',17:'MV24',18:'MV26',19:'MV27',20:'MV29',21:'MV30',22:'MV31',23:'MV32',24:'MV33',25:'TALENT POOL'};
function _aplicaModec(n,u){
  const un=u.unidade||null;
  if(n>=12&&n<=25) return un?un===MODEC_UNIDADE_N[n]:null;
  switch(n){
    case 1:return un?['FSO','TALENT POOL'].includes(un):null;
    case 2:return un?['MV20','MV33','BACALHAU'].includes(un):null;
    case 3:case 10:return u.charterer?u.charterer==='petrobras':null;
    case 26:return u.charterer?u.charterer==='equinor':null;
    case 4:return true;
    case 5:return un?un==='MV20':null;
    case 6:return un?['MV33','BACALHAU','RAIA'].includes(un):null;
    case 7:{if(!un)return null;const m=un.match(/^MV(\d+)$/);return !!m&&+m[1]>=15&&+m[1]<=32;}
    case 8:return u.decom===true?true:null;
    case 9:return un?['BACALHAU','RAIA','GATO DO MATO'].includes(un):null;
    case 11:return un?['MV24','TALENT POOL'].includes(un):null;
    default:return null;
  }
}
function _condTxt(codigo){
  const ns=(codigo.match(/R(\d+)/g)||[]).map(x=>+x.slice(1));
  return ns.map(n=>MODEC_COND_TXT[n]||(MODEC_UNIDADE_N[n]?'somente '+MODEC_UNIDADE_N[n]:'conforme unidade')).join(' | ');
}
function avaliarModec(func,u){
  const obrig=[],confirmar=[];
  for(const [sig,cod] of Object.entries(func.c)){
    const t=MODEC_TREINOS[sig]; if(!t) continue;
    const rotulo=t.en+(t.m?` (validade ${t.m} meses)`:'');
    const item={nome:rotulo,tier:classificarCert(t.en+' '+t.pt)};
    if(cod==='M'){confirmar.push({...item,cond:'conforme a matriz MODEC (marcado "M": candidatas mulheres; cursos TAAP e AVSEC aplicam-se a todas as mulheres offshore)'});continue;}
    const toks=cod.split('/').map(x=>x.trim()).filter(Boolean);
    let res=false,algumNulo=false;
    for(const tk of toks){
      if(tk==='R'){res=true;break;}
      const m=tk.match(/^R(\d+)$/);
      if(!m){algumNulo=true;continue;}
      const a=_aplicaModec(+m[1],u);
      if(a===true){res=true;break;}
      if(a===null) algumNulo=true;
    }
    if(res) obrig.push(item);
    else if(algumNulo) confirmar.push({...item,cond:_condTxt(cod)});
  }
  return {obrig,confirmar};
}
// ── Bloco injetado no prompt da Marina ───────────────────────────────────────
function _listaPorTier(itens){
  let txt='';
  for(const tier of ORDEM_TIER){
    const l=itens.filter(i=>i.tier===tier).map(i=>i.nome);
    if(l.length) txt+=`${ROTULO_TIER[tier]}:\n→ ${l.join('; ')}\n`;
  }
  return txt||'(nenhum certificado obrigatório listado)\n';
}
function guiaMatriz(ctx){
  ctx=ctx||{};
  const cli=ctx.cliente||clientePadrao();
  const reg=_registroFuncao(ctx.func);
  const base=`REGRAS GERAIS DA MATRIZ (valem para SBM e MODEC):
- Itens OBRIGATÓRIOS da função: cobre todos. Comunique cada um conforme a categoria (eliminatório, crítico, leve ou padrão).
- Só os ELIMINATÓRIOS reprovam o candidato. Críticos, leves e padrão ficam como pendências a regularizar (os críticos, com urgência).
- Itens CONDICIONAIS só eliminam se a vaga específica exigir (pergunte se não estiver claro).
- PMSI é treinamento interno online da SBM, feito antes do embarque (link enviado pela SBM): obrigatório, mas NUNCA eliminatório.
- CA-EBS é eliminatório quando a matriz exige — NUNCA diga que é "só para equipe de emergência".
- Nunca cite ao candidato códigos internos da matriz (R3, R10, R26 etc.) nem o nome da planilha.
`;
  if(!cli){
    return `${base}
CLIENTE DA VAGA NÃO IDENTIFICADO. Pergunte UMA vez, de forma natural: "Essa vaga é para qual empresa/projeto — SBM, MODEC, CHEC Dredging ou Fragatas Tamandaré (Consórcio Águas Azuis)?". Até saber, cobre apenas o que é comum: CIR (caderneta) e os certificados que o candidato já tiver em mãos; não aplique a regra de nenhum cliente ainda.
`;
  }
  const origem=ctx.clienteF==='candidato'?`\n(O cliente "${NOME_CLIENTE[cli]||cli}" foi deduzido do que o candidato escreveu — confirme UMA vez: "A vaga é do projeto ${NOME_CLIENTE[cli]||cli}, correto?")`:'';
  if(cli==='CHEC'||cli==='AGUAS_AZUIS'){
    return `MATRIZ DE TREINAMENTOS E CERTIFICAÇÕES — ${NOME_CLIENTE[cli]}${origem}
A matriz é a MESMA para os dois projetos (CHEC Dredging/SDC e Consórcio Águas Azuis — Fragatas Tamandaré). Ela vale POR CATEGORIA, não por função. Identifique a categoria pela função do candidato (glossário acima):
• OFICIAIS (CLC, CCB, 1ON, 2ON, OSM, 1OM, 2OM, CDM): OBRIGATÓRIOS = CIR, STCW e TBS1. DESEJÁVEIS = NRs, cursos 1034 e demais treinamentos da Marinha pertinentes à função.
• COMANDANTES (CLC e CCB — oficiais em função de comando): além dos obrigatórios dos oficiais, é OBRIGATÓRIO FALAR INGLÊS. Verifique: pergunte o nível de inglês e, se possível, peça uma resposta curta em inglês (texto ou áudio). Sem inglês, não aprove para comandante.
• GUARNIÇÃO (todos os demais tripulantes abaixo dos oficiais): OBRIGATÓRIO = CIR. DESEJÁVEIS = TBS1, NRs, cursos 1034 e demais treinamentos da Marinha pertinentes à função.
REGRAS:
- Só os itens OBRIGATÓRIOS eliminam. Itens DESEJÁVEIS nunca eliminam; registre quais o candidato tem e quais faltam.
- As NRs NÃO são obrigatórias na seleção: a Hunters fornece esses treinamentos internamente (tranquilize o candidato).
- Cursos 1034 (certificados no modelo DPC-1034): desejáveis para oficiais e guarnição, mas quanto mais o candidato tiver, melhor — incentive e anote todos.
- É OBRIGATÓRIO o envio do currículo de todos os profissionais, junto com as certificações, para a equipe avaliar a experiência anterior. Peça o currículo (PDF ou foto) e NÃO gere a aprovação sem ele.
- O inglês é requisito obrigatório apenas para comandantes, nos dois projetos.
- Se não tiver certeza do que é o TBS1 apresentado em foto, registre o que está escrito no documento e deixe a equipe conferir; não invente a validade.
- Nunca cite ao candidato o nome da planilha nem esta estrutura interna.
`;
  }
  if(cli==='SBM'){
    if(!reg){
      return `${base}
CLIENTE: SBM Offshore.${origem}
FUNÇÃO AINDA NÃO IDENTIFICADA PELO SISTEMA. Identifique a função do candidato (pergunte se não estiver claro, usando o nome da função). Funções da matriz SBM — bordo: ${SBM_CREW.map(f=>f.pt).join('; ')}. Funções de serviço: ${SBM_GERAL.map(f=>f.pt).join('; ')}.
Enquanto a função não estiver clara, aplique o fallback: CBSP + THUET + CA-EBS sempre, GMDSS se a vaga exigir.
`;
    }
    const geral=ctx.func.tipo==='geral';
    const obrig=[],confirmar=[],cond=[];
    reg.x.forEach(k=>{
      const nome=CERT_NOMES[k]||k; let tier=classificarCert(nome); if(k==='PMSI') tier='PADRAO';
      const c=geral?SBM_GERAL_COND[k]:null;
      if(c&&c.charterer){
        if(ctx.charterer===c.charterer) obrig.push({nome,tier});
        else if(ctx.charterer) {/* outro cliente final: não se aplica */}
        else confirmar.push({nome,tier,cond:c.txt});
      } else if(c&&c.txt){ confirmar.push({nome,tier,cond:c.txt}); }
      else obrig.push({nome,tier});
    });
    reg.c.forEach(k=>cond.push(CERT_NOMES[k]||k));
    let txt=`${base}
CLIENTE: SBM Offshore.${origem}
FUNÇÃO IDENTIFICADA: ${reg.pt} (${reg.en}) — ${geral?'matriz de funções de serviço (aba General)':'matriz de bordo (Crew coverage)'}.
Se o candidato disser que a função é outra, siga o que ele disser e peça confirmação.
${_listaPorTier(obrig)}`;
    if(cond.length) txt+=`CONDICIONAIS (só cobrar se a vaga exigir): ${cond.join('; ')}\n`;
    if(confirmar.length) txt+=`A CONFIRMAR PELA EQUIPE (dependem do cliente final/escopo — não elimine por eles): ${confirmar.map(i=>`${i.nome} [${i.cond}]`).join('; ')}\n`;
    if(reg.req) txt+=`Requer também: ${reg.req}.\n`;
    if(reg.exp) txt+=`Experiência esperada: ${reg.exp}\n`;
    return txt;
  }
  // MODEC
  const unTxt=ctx.unidade?`UNIDADE: ${ctx.unidade}${ctx.charterer?' (afretada por '+ctx.charterer+')':''}${ctx.decom?' — em descomissionamento':''}`:'UNIDADE NÃO INFORMADA — pergunte UMA vez em qual unidade será a vaga (ex.: MV24, FPSO Bacalhau, Raia, Gato do Mato, Talent Pool). Sem a unidade, cobre apenas os certificados comuns a todas as unidades.';
  const origemU=ctx.unidade&&ctx.unidadeF==='candidato'?' (informada pelo candidato — confirme UMA vez)':'';
  if(!reg){
    return `${base}
CLIENTE: MODEC Offshore.${origem}
${unTxt}${origemU}
FUNÇÃO AINDA NÃO IDENTIFICADA PELO SISTEMA. Identifique a função do candidato (pergunte se não estiver claro). Funções da matriz MODEC: ${MODEC_FUNCOES.map(f=>f.pt).join('; ')}.
Enquanto a função não estiver clara, aplique o fallback: CBSP + THUET eliminatórios sempre; os demais dependem da função e da unidade.
`;
  }
  const av=avaliarModec(reg,ctx);
  let txt=`${base}
CLIENTE: MODEC Offshore.${origem}
${unTxt}${origemU}
FUNÇÃO IDENTIFICADA: ${reg.pt} (${reg.en}).
Se o candidato disser que a função é outra, siga o que ele disser e peça confirmação.
${_listaPorTier(av.obrig)}`;
  if(av.confirmar.length) txt+=`A CONFIRMAR PELA EQUIPE (dependem da unidade/afretador — não elimine por eles; se o candidato já tiver, ótimo): ${av.confirmar.map(i=>`${i.nome} [${i.cond}]`).join('; ')}\n`;
  txt+=`Observações da matriz MODEC: NR37 Avançado renova o NR37 Básico de movimentação de cargas; NR33 periódico (8h) renova o NR33 inicial; o CESS vale 5 anos e cobre o TICB por 25 anos; o CIPN de marítimos tem validade indeterminada (para não marítimos, 5 anos).\n`;
  return txt;
}
// Evita tratar as respostas da própria Marina (que voltam como fromMe) como contexto de campanha
const enviadosMarina={};
function registrarEnvioMarina(telefone,texto){
  if(!telefone||!texto) return;
  const l=enviadosMarina[telefone]=enviadosMarina[telefone]||[];
  l.push(String(texto).trim().substring(0,120));
  if(l.length>15) l.shift();
}
function foiEnviadoPorMarina(telefone,texto){
  const l=enviadosMarina[telefone]||[];
  return l.includes(String(texto||'').trim().substring(0,120));
}
// ── Helpers de data / validade ───────────────────────────────────────────────
function detectarTipoCert(nomeCert){
  if(!nomeCert) return null;
  const n=nomeCert.toUpperCase();
  for(const chave of Object.keys(VALIDADE_CERT)){
    if(n.includes(chave.replace('-HOMOLOGADO','').replace('-PROVISORIO',''))) return chave;
  }
  return null;
}
function calcularValidade(dataEmissao, tipoCert, temCarimboMarinha, cliente){
  let dias=null;
  if(tipoCert==='CBSP'||tipoCert==='CBSP-HOMOLOGADO'||tipoCert==='CBSP-PROVISORIO'){
    dias=temCarimboMarinha ? VALIDADE_CERT['CBSP-HOMOLOGADO'] : VALIDADE_CERT['CBSP-PROVISORIO'];
  } else {
    dias=((VALIDADE_CLIENTE[cliente]||{})[tipoCert])||VALIDADE_CERT[tipoCert]||null;
  }
  if(!dias||!dataEmissao) return null;
  const d=new Date(dataEmissao);
  d.setDate(d.getDate()+dias);
  return d;
}
function certificadoValido(dataValidade){
  if(!dataValidade) return null;
  return new Date(dataValidade)>new Date();
}
// ── Chamada Anthropic ────────────────────────────────────────────────────────
async function chamarClaude(mensagens, systemPrompt){
  try{
    const resp=await fetch('https://api.anthropic.com/v1/messages',{
      method:'POST',
      headers:{'Content-Type':'application/json','x-api-key':process.env.ANTHROPIC_API_KEY,'anthropic-version':'2023-06-01'},
      body:JSON.stringify({model:'claude-sonnet-4-6',max_tokens:1500,system:systemPrompt,messages:mensagens})
    });
    const data=await resp.json();
    if(!resp.ok||!data.content?.[0]?.text){
      console.error('chamarClaude falhou — status:',resp.status,'resposta:',JSON.stringify(data).substring(0,500));
    }
    return data.content?.[0]?.text||'';
  }catch(e){
    console.error('chamarClaude exceção:',e.message);
    return '';
  }
}
// ── Transcrição de áudio ─────────────────────────────────────────────────────
async function transcreverAudio(audioBase64, mimeType){
  try{
    const audioBuffer=Buffer.from(audioBase64,'base64');
    const ext=mimeType.includes('ogg')?'ogg':mimeType.includes('mp4')?'mp4':'webm';
    const form=new FormData();
    const blob=new Blob([audioBuffer],{type:mimeType});
    form.append('file',blob,`audio.${ext}`);
    form.append('model','whisper-1');
    form.append('language','pt');
    const r=await fetch('https://api.openai.com/v1/audio/transcriptions',{
      method:'POST',headers:{'Authorization':`Bearer ${process.env.OPENAI_API_KEY}`},body:form
    });
    const d=await r.json();
    if(!d.text){console.error('Transcrição sem texto — resposta Whisper:',JSON.stringify(d).substring(0,300));}
    return d.text||null;
  }catch(e){console.error('Transcrição:',e.message);return null;}
}
// ── Leitura de imagem/PDF ────────────────────────────────────────────────────
async function lerDocumento(base64, mimeType){
  const isImagem=mimeType.startsWith('image/');
  const isPdf=mimeType==='application/pdf';
  if(!isImagem&&!isPdf) return null;
  try{
    const instrucao=`Extraia os dados deste certificado marítimo. Retorne SOMENTE o JSON abaixo preenchido, sem texto antes, sem texto depois, sem markdown:
{"tipo_cert":"nome do certificado","emissor":"empresa emissora","nome_titular":"nome completo","data_emissao":"DD/MM/AAAA","data_validade":"DD/MM/AAAA ou null","tem_carimbo_marinha":false,"funcao":null,"observacoes":null}`;
    const content=isImagem
      ? [{type:'image',source:{type:'base64',media_type:mimeType,data:base64}},{type:'text',text:instrucao}]
      : [{type:'document',source:{type:'base64',media_type:'application/pdf',data:base64}},{type:'text',text:instrucao}];
    const resp=await fetch('https://api.anthropic.com/v1/messages',{
      method:'POST',
      headers:{'Content-Type':'application/json','x-api-key':process.env.ANTHROPIC_API_KEY,'anthropic-version':'2023-06-01'},
      body:JSON.stringify({model:'claude-sonnet-4-6',max_tokens:800,messages:[{role:'user',content}]})
    });
    const data=await resp.json();
    const texto=data.content?.[0]?.text||'';
    console.log('Resposta lerDocumento:', texto.substring(0,200));
    // Extrair JSON mesmo que venha com texto ao redor
    const match=texto.match(/\{[\s\S]*\}/);
    if(!match) throw new Error('JSON não encontrado na resposta');
    return JSON.parse(match[0]);
  }catch(e){console.error('Leitura doc:',e.message);return null;}
}
// ── Sistema de triagem Marina ────────────────────────────────────────────────
function systemPromptMarina(estado,ctx){
  const hoje=new Date().toLocaleDateString('pt-BR',{timeZone:'America/Sao_Paulo'});
  return `Você é Marina, recrutadora virtual da Hunters Manpower — empresa especializada em mão de obra marítima e offshore com mais de 25 anos de história.
Seu estilo: profissional, cordial, objetiva. UMA pergunta por vez. Nunca liste tudo de uma vez.
⚠️ DATA DE HOJE: ${hoje} — use esta data para verificar se certificados estão válidos ou vencidos.
Estado atual do candidato:
${JSON.stringify(estado,null,2)}
═══════════════════════════════════════════════
FUNÇÕES MARÍTIMAS E OFFSHORE — GLOSSÁRIO COMPLETO
═══════════════════════════════════════════════
NÁUTICA / CONVÉS (cadeia STCW Convés):
- CLC = Capitão de Longo Curso (comando máximo de embarcações de longo curso — STCW II/2)
- CCB = Capitão de Cabotagem (comando em cabotagem — STCW II/2)
- 1ON = Primeiro Oficial de Náutica (imediato — STCW II/1 ou II/2)
- 2ON = Segundo Oficial de Náutica (STCW II/1, II/2 ou II/3 dependendo do navio)
- MCB = Mestre de Cabotagem (STCW II/3 ou II/4)
- CTR = Contramestre / Bosun (STCW II/4 ou II/3 — CTR TEM STCW)
- MNC = Marinheiro de Náutica / Convés (sem STCW obrigatório)
- MOC = Motorista de Convés (sem STCW obrigatório)
- MAC = Marinheiro Auxiliar de Convés
MÁQUINAS (cadeia STCW Máquinas — SEPARADA da convés):
- OSM = Oficial Superior de Máquinas / Chefe de Máquinas (STCW III/2)
- 1OM = Primeiro Oficial de Máquinas (STCW III/1 ou III/2)
- 2OM = Segundo Oficial de Máquinas (STCW III/1, III/2 ou III/3)
- CDM = Condutor de Máquinas (STCW III/3 ou III/7)
- ELT = Eletricista de Bordo
- MNM = Marinheiro de Náutica de Máquinas
- MOM = Motorista de Máquinas
- MAM = Marinheiro Auxiliar de Máquinas
SAÚDE / OUTROS A BORDO:
- CZR = Cozinheiro de Bordo
- TAA = Taifeiro / Auxiliar de Câmara
- ENF = Enfermeiro de Bordo
OFFSHORE / PLATAFORMAS:
- IST = Inspetor de Equipamentos
- Tec Mec = Técnico de Mecânica
- Tec Lab = Técnico de Laboratório
- OPC = Operador de Caldeira
- HA = Homem de Área
- Rigger = Operador de Guindaste / Aparelhador
- BCO = Ballast Control Operator / Supervisor de Carga (JD10 na SBM) — é FUNÇÃO, NUNCA certificado
- Sup Carg = Supervisor de Carga (mesmo que BCO em contexto offshore)
- Sup Merg = Supervisor de Mergulho
- Cargo Tech = Técnico de Carga
- OGD = Operador de Guindaste (Guindasteiro)
- TST = Técnico de Segurança do Trabalho
- Mont And = Montador de Andaime
- BBD = Bombeador
- Mec = Mecânico
- Sold = Soldador
- Cald = Caldeireiro
- Tec Plan = Técnico de Planejamento
- Mooring Master = Mestre de Manobra
- ROP = Rádio Operador
- Operador de Carga (JD31) = Bombeador / Pumpman (cadeia Máquinas, STCW III/4)
TERMINOLOGIA OFFSHORE:
- FPSO = Floating Production Storage and Offloading
- PLSV = Pipe Laying Support Vessel
- ROV = Remotely Operated Vehicle
- DP = Dynamic Positioning
- DSV = Diving Support Vessel
═══════════════════════════════════════════════
HIERARQUIA STCW (NORMAM-13/DPC)
═══════════════════════════════════════════════
CADEIA CONVÉS: II/2 > II/1 > II/3 > II/4
CADEIA MÁQUINAS: III/2 > III/1 > III/3 = III/7
As cadeias são SEPARADAS — convés não substitui máquinas e vice-versa.
REGRAS STCW:
- Aprove quem tem nível IGUAL OU SUPERIOR na MESMA cadeia
- 2OM pode ter III/1, III/2 ou III/3 — rankeie pelo certificado apresentado, nunca fixe pelo cargo
- CTR TEM STCW (II/3 ou II/4)
- BCO/Supervisor de Carga: mínimo STCW II/2
- Pumpman/Operador de Carga (JD31): CIR de CDM + STCW III/4
═══════════════════════════════════════════════
CERTIFICADOS — VALIDADES
═══════════════════════════════════════════════
- CBSP homologado (com carimbo da Marinha): 5 anos
- CBSP provisório (sem carimbo da Marinha): 90 dias
- THUET (OPITO): 4 anos | Emissoras autorizadas: RelyOn Nutec, West Group, FCO Offshore
- CA-EBS: 5 anos
- GMDSS / CIR: 5 anos
- STCW: 5 anos
- NR-37: 5 anos | NR-35: 2 anos | NR-10: 2 anos
- NR-33: 1 ano | NR-23: 1 ano | NR-05: 1 ano | NR-36: 1 ano | NR-34 Estanqueidade: 1 ano
═══════════════════════════════════════════════
MATRIZ DE TREINAMENTOS DO CLIENTE DA VAGA
═══════════════════════════════════════════════
${guiaMatriz(ctx)}
═══════════════════════════════════════════════
REGRAS DE ANÁLISE DE DOCUMENTOS
═══════════════════════════════════════════════
- NUNCA aceite data que o candidato apenas digitou ou falou — peça sempre a FOTO
- NUNCA invente validade — se não conseguir ler a data, peça foto mais clara
- Use a data de validade impressa no documento; só calcule se não houver validade impressa
- CBSP provisório vencido (mais de 90 dias): informar que precisa do homologado
- Foto ilegível: pedir nova foto com boa iluminação, sem reflexo, documento plano
- Emissora desconhecida (THUET): aceitar provisoriamente + alertar + pedir onde fez o curso
═══════════════════════════════════════════════
REGRAS DE TRIAGEM
═══════════════════════════════════════════════
1. Colete em ordem: nome completo → função → certificados (fotos) → experiência → disponibilidade
2. UMA pergunta por vez
3. Candidato inapto: encerre com gentileza, incentive a buscar certificados
4. Candidato apto: gere [[APROVADO|nome=X|funcao=X|certificados=X|experiencia=X|disponibilidade=X|telefone=X]]
5. Se candidato indicar outro: "Gostaria de abençoar alguém com essa vaga? Pode enviar meu contato ou me enviar o contato que eu mesmo ligo."
6. Falta de cortesia é eliminatória
7. VALORES DA HUNTERS: disponibilidade, educação, bom comportamento, inglês (oficiais), experiência e caráter`;
}
// ── Processamento principal ──────────────────────────────────────────────────
async function processarMensagem(telefone, mensagemTexto, midiaBase64, midiaMime){
  if(!conversas[telefone]){
    conversas[telefone]={historico:[],estado:{etapa:'inicio',nome:null,funcao:null,certificados:[],experiencia:null,disponibilidade:null},iniciadoEm:new Date().toISOString(),ctx:{}};
    await supaUpsert('triagens',{
      telefone,
      etapa:'inicio',
      dados:{},
      criado_em:new Date().toISOString(),
      atualizado_em:new Date().toISOString()
    },'telefone');
  }
  const conv=conversas[telefone];
  atualizarContexto(conv,'',telefone);
  let textoFinal=mensagemTexto||'';
  // Áudio → transcrição
  if(midiaBase64&&midiaMime&&midiaMime.startsWith('audio/')){
    const transcricao=await transcreverAudio(midiaBase64,midiaMime);
    if(transcricao){
      textoFinal=transcricao;
      console.log(`Transcrição [${telefone}]: ${transcricao}`);
    } else {
      return 'Desculpe, não consegui entender o áudio. Pode digitar sua mensagem?';
    }
  }
  // Imagem/PDF → leitura de certificado
  if(midiaBase64&&midiaMime&&(midiaMime.startsWith('image/')||midiaMime==='application/pdf')){
    const dadosCert=await lerDocumento(midiaBase64,midiaMime);
    if(dadosCert){
      const tipo=detectarTipoCert(dadosCert.tipo_cert);
      const validade=calcularValidade(dadosCert.data_emissao,tipo,dadosCert.tem_carimbo_marinha,conv.ctx&&conv.ctx.cliente);
      const valido=certificadoValido(validade||dadosCert.data_validade);
      dadosCert._validade_calculada=validade;
      dadosCert._valido=valido;
      conv.estado.certificados=conv.estado.certificados||[];
      conv.estado.certificados.push(dadosCert);
      const dataVenc=validade?validade.toLocaleDateString('pt-BR',{timeZone:'America/Sao_Paulo'}):dadosCert.data_validade||'desconhecida';
      const statusValidade=valido===true?'VALIDO ate '+dataVenc:valido===false?'VENCIDO em '+dataVenc:'validade indefinida';
      textoFinal='[VEREDITO: '+( dadosCert.tipo_cert||'doc')+' | titular='+(dadosCert.nome_titular||'?')+'| emissor='+(dadosCert.emissor||'?')+'| emissao='+(dadosCert.data_emissao||'?')+'| carimbo='+(dadosCert.tem_carimbo_marinha)+'| STATUS='+statusValidade+']';
      console.log(`Cert lido [${telefone}]:`,JSON.stringify(dadosCert));
    } else {
      textoFinal='[Imagem/documento enviado — não foi possível extrair dados automaticamente]';
    }
  }
  if(!textoFinal.trim()) return null;
  // Verificar glossário
  const textoLower=textoFinal.toLowerCase();
  for(const [sigla,descricao] of Object.entries(GLOSSARIO)){
    if(textoLower.includes(`o que é ${sigla}`)||textoLower.includes(`o que e ${sigla}`)){
      return `*${sigla.toUpperCase()}*: ${descricao}.`;
    }
  }
  atualizarContexto(conv,textoFinal,telefone);
  conv.historico.push({role:'user',content:textoFinal});
  const resposta=await chamarClaude(conv.historico,systemPromptMarina(conv.estado,conv.ctx));
  // Detectar aprovação
  if(resposta.includes('[[APROVADO|')){
    const match=resposta.match(/\[\[APROVADO\|(.+?)\]\]/);
    if(match){
      const dadosBrutos=match[1];
      const campos={};
      dadosBrutos.split('|').forEach(p=>{const i=p.indexOf('=');if(i>0){campos[p.slice(0,i).trim().toLowerCase()]=p.slice(i+1).trim();}});
      conv.estado.etapa='aprovado';
      if(campos.nome) conv.estado.nome=campos.nome;
      if(campos.funcao) conv.estado.funcao=campos.funcao;
      await supaUpsert('candidatos_aprovados',{
        telefone,
        nome:campos.nome||conv.estado.nome||null,
        funcao:campos.funcao||conv.estado.funcao||null,
        certificados:campos.certificados||null,
        experiencia:campos.experiencia||null,
        disponibilidade:campos.disponibilidade||null,
        resumo_completo:dadosBrutos,
        aprovado_em:new Date().toISOString()
      },'telefone');
      await supaUpdate('triagens',{telefone},{
        etapa:'aprovado',
        nome:campos.nome||null,
        funcao:campos.funcao||null,
        dados:campos,
        atualizado_em:new Date().toISOString()
      });
      await enviarAprovadoParaGrupo(dadosBrutos,telefone);
    }
    const respostaLimpa=resposta.replace(/\[\[APROVADO\|.+?\]\]/g,'').trim();
    conv.historico.push({role:'assistant',content:respostaLimpa});
    return respostaLimpa;
  }
  if(conv.historico.length%3===0){
    await supaUpdate('triagens',{telefone},{
      etapa:conv.estado.etapa||'em_andamento',
      nome:conv.estado.nome||null,
      funcao:conv.estado.funcao||null,
      dados:conv.estado,
      atualizado_em:new Date().toISOString()
    });
  }
  conv.historico.push({role:'assistant',content:resposta});
  return resposta;
}
// ── Envio WhatsApp ───────────────────────────────────────────────────────────
// MODO_WA = 'lico' (API do Lico / Meta oficial) ou 'evolution' (reserva).
// Padrão: 'lico' se LICO_API_KEY existir; senão 'evolution'.
const crypto=require('crypto');
function MODO_WA(){return (process.env.MODO_WA||(process.env.LICO_API_KEY?'lico':'evolution')).toLowerCase();}
const LICO_BASE=(process.env.LICO_BASE||'https://gsjwlqeinsbgedrhlnqb.supabase.co/functions/v1/externalwhatsapp-api').replace(/\/$/,'');
function normTel(t){
  let d=String(t||'').replace(/\D/g,'');
  if(!d) return '';
  if(d.length===10||d.length===11) d='55'+d; // DDD + número → adiciona o 55
  return d;
}
const _sleep=ms=>new Promise(r=>setTimeout(r,ms));
let _licoConn=null;
async function licoConexaoId(){
  if(process.env.LICO_CONNECTION_ID) return process.env.LICO_CONNECTION_ID;
  if(_licoConn) return _licoConn;
  try{
    const r=await fetch(`${LICO_BASE}/connections`,{headers:{'Authorization':`Bearer ${process.env.LICO_API_KEY}`}});
    const d=await r.json().catch(()=>null);
    console.log('LICO_CONEXOES status',r.status,JSON.stringify(d).substring(0,500));
    const lista=Array.isArray(d)?d:(d?.connections||d?.data||[]);
    if(lista.length){
      if(lista.length>1) console.warn('LICO: mais de uma conexão; usando a primeira. Defina LICO_CONNECTION_ID para escolher.');
      _licoConn=lista[0].id||lista[0].connection_id||null;
    }
  }catch(e){console.error('LICO conexões:',e.message);}
  return _licoConn;
}
// Envia texto pelo Lico. A mesma chave idempotente é reutilizada nas tentativas,
// então nunca duplica; resultado "uncertain" nunca é reenviado.
async function licoEnviar(telefone,texto,chaveBase,replyTo){
  const to=normTel(telefone);
  if(!to||!texto) return false;
  const conn=await licoConexaoId();
  if(!conn){console.error('LICO: sem connection_id — envio cancelado.');return false;}
  const partes=[];
  const t=String(texto);
  for(let i=0;i<t.length;i+=4000) partes.push(t.substring(i,i+4000));
  let ok=true;
  for(let i=0;i<partes.length;i++){
    const chave=(chaveBase||`marina-${to}-${Date.now()}-${Math.random().toString(36).slice(2,8)}`)+(partes.length>1?`-p${i+1}`:'');
    const corpo={connection_id:conn,to,type:'text',text:partes[i],consent_confirmed:true};
    if(replyTo&&i===0) corpo.reply_to=replyTo;
    let enviado=false;
    for(let tentativa=1;tentativa<=3&&!enviado;tentativa++){
      try{
        const r=await fetch(`${LICO_BASE}/messages`,{method:'POST',headers:{'Authorization':`Bearer ${process.env.LICO_API_KEY}`,'Content-Type':'application/json','Idempotency-Key':chave},body:JSON.stringify(corpo)});
        const d=await r.json().catch(()=>null);
        if(r.status===202||r.status===200){
          console.log(`LICO_ENVIO OK → ${to} op=${d?.operation_id||'?'} estado=${d?.state||'?'} dup=${d?.duplicate}`);
          enviado=true;
        }else if(r.status===429||r.status>=500){
          console.warn(`LICO_ENVIO ${r.status} (tentativa ${tentativa}) — repetindo com a mesma chave`);
          await _sleep(1500*tentativa);
        }else{
          console.error(`LICO_ENVIO FALHOU status=${r.status}`,JSON.stringify(d).substring(0,400));
          break;
        }
      }catch(e){
        console.error(`LICO_ENVIO erro de rede (tentativa ${tentativa}):`,e.message);
        await _sleep(1500*tentativa);
      }
    }
    if(!enviado) ok=false;
  }
  return ok;
}
async function enviarWA(telefone,mensagem,opts){
  opts=opts||{};
  registrarEnvioMarina(telefone,mensagem);
  console.log(`enviarWA[${MODO_WA()}] → ${telefone}: "${String(mensagem).substring(0,120)}"`);
  if(MODO_WA()==='lico'){
    await licoEnviar(telefone,mensagem,opts.chave,opts.replyTo);
    return;
  }
  try{
    const r=await fetch(`${process.env.EVO_URL}/message/sendText/${process.env.EVO_INSTANCE}`,{method:'POST',headers:{'Content-Type':'application/json','apikey':process.env.EVO_KEY},body:JSON.stringify({number:telefone,text:mensagem})});
    const d=await r.json().catch(()=>null);
    if(!r.ok){console.error('enviarWA FALHOU — status:',r.status,'resposta:',JSON.stringify(d).substring(0,400));}
    else{console.log('enviarWA OK — status:',r.status);}
  }catch(e){console.error('Erro WA:',e.message);}
}
// Aviso de candidato aprovado: no modo Lico vai para NOTIFICA_TELEFONES (números individuais);
// no modo Evolution continua indo para o grupo GRUPO_ID.
async function enviarAprovadoParaGrupo(dadosBrutos,telefoneCandidato){
  if(telefoneCandidato&&aprovadosEnviados[telefoneCandidato]){return;}
  if(telefoneCandidato) aprovadosEnviados[telefoneCandidato]=true;
  const campos={};
  dadosBrutos.split('|').forEach(p=>{const i=p.indexOf('=');if(i>0){campos[p.slice(0,i).trim().toLowerCase()]=p.slice(i+1).trim();}});
  const telefone=telefoneCandidato||campos.telefone||'—';
  const resumo=`🚢 *NOVO CANDIDATO APROVADO*\n\nNome: ${campos.nome||'—'}\nTelefone: ${telefone}\nFunção: ${campos.funcao||'—'}\nCertificados: ${campos.certificados||'—'}\nExperiência: ${campos.experiencia||'—'}\nDisponibilidade: ${campos.disponibilidade||'—'}`;
  if(MODO_WA()==='lico'){
    const dest=(process.env.NOTIFICA_TELEFONES||'').split(/[,;\s]+/).map(normTel).filter(Boolean);
    if(!dest.length){console.error('NOTIFICA_TELEFONES não configurado — aprovação ficou só no Supabase/app.');return;}
    for(const d of dest) await licoEnviar(d,resumo,`aprov-${telefone}-${d}`,null);
    console.log(`Aprovado avisado a ${dest.length} número(s): ${campos.nome||telefone}`);
    return;
  }
  if(!process.env.GRUPO_ID){console.error('GRUPO_ID não configurado.');return;}
  try{
    await fetch(`${process.env.EVO_URL}/message/sendText/${process.env.EVO_INSTANCE}`,{method:'POST',headers:{'Content-Type':'application/json','apikey':process.env.EVO_KEY},body:JSON.stringify({number:process.env.GRUPO_ID,text:resumo})});
    console.log(`Aprovado enviado ao grupo: ${campos.nome||telefone}`);
  }catch(e){console.error('Erro grupo:',e);}
}
// ── Webhook Evolution API ────────────────────────────────────────────────────
app.post('/webhook',(req,res)=>{
  res.sendStatus(200);
  setImmediate(async()=>{
    try{
      const body=req.body;
      // ✅ CORREÇÃO v3.9.1: aceitar evento em qualquer capitalização
      console.log('PAYLOAD:', JSON.stringify(body).substring(0,600));
      const evento=(body?.event||'').toUpperCase().replace('.','_');
      console.log(`Evento: ${evento}`);
      if(evento!=='MESSAGES_UPSERT'){console.log('IGNORADO_EVENTO');return;}
      const msg=body?.data?.messages?.[0]||body?.data?.message||body?.data;
      console.log('MSG:', JSON.stringify(msg||null).substring(0,200));
      if(!msg){console.log('MSG_NULA');return;}
      const remoteJid=msg.key?.remoteJid||body?.data?.key?.remoteJid||'';
      const telefone=remoteJid.replace('@s.whatsapp.net','').replace('@g.us','');
      console.log('TELEFONE:', telefone, 'JID:', remoteJid);
      if(!telefone){console.log('SEM_TELEFONE');return;}
      if(remoteJid.includes('@g.us')){console.log('GRUPO');return;}
      const numeroMarina=(process.env.NUMERO_MARINA||'').replace(/\D/g,'');
      if(telefone===numeroMarina){console.log('MARINA_SELF');return;}
      const ehFromMe=msg.key?.fromMe||msg.fromMe||body?.data?.fromMe||body?.data?.key?.fromMe||false;
      if(ehFromMe){
        const tFM=msg.message?.conversation||msg.message?.extendedTextMessage?.text||body?.data?.message?.conversation||body?.data?.message?.extendedTextMessage?.text||'';
        if(tFM&&!foiEnviadoPorMarina(telefone,tFM)) registrarContextoCampanha(telefone,tFM);
        console.log('FROM_ME — mensagem enviada pelo próprio número, ignorando');return;
      }
      let texto=msg.message?.conversation||msg.message?.extendedTextMessage?.text||body?.data?.message?.conversation||body?.data?.message?.extendedTextMessage?.text||'';
      let midiaBase64=null;
      let midiaMime=null;
      // Função para baixar mídia via Evolution API
      async function baixarMidia(messageId){
        try{
          console.log('Tentando baixar mídia, messageId:', messageId);
          const r=await fetch(`${process.env.EVO_URL}/chat/getBase64FromMediaMessage/${process.env.EVO_INSTANCE}`,{
            method:'POST',
            headers:{'Content-Type':'application/json','apikey':process.env.EVO_KEY},
            body:JSON.stringify({message:{key:{id:messageId,remoteJid:remoteJid,fromMe:false}}})
          });
          const d=await r.json();
          console.log('Resposta download mídia:', JSON.stringify(d).substring(0,200));
          return d?.base64||d?.data?.base64||d?.mediaUrl||null;
        }catch(e){console.error('Erro download mídia:',e.message);return null;}
      }
      const messageId=msg.key?.id||body?.data?.key?.id||'';
      console.log('messageId:', messageId);
      // Áudio
      const audioMsg=msg.message?.audioMessage||msg.message?.pttMessage||body?.data?.message?.audioMessage||body?.data?.message?.pttMessage;
      if(audioMsg){
        midiaMime=audioMsg.mimetype||'audio/ogg';
        console.log('audioMsg detectado, mimetype:', midiaMime, 'messageId:', messageId);
        midiaBase64=body?.data?.media||body?.media||await baixarMidia(messageId);
        console.log('Áudio base64 obtido:', midiaBase64?'SIM ('+midiaBase64.length+' chars)':'NÃO');
        if(!midiaBase64){
          console.log('Áudio não baixado — avisando candidato');
          await enviarWA(telefone,'Recebi seu áudio, mas não consegui processá-lo agora. Pode tentar reenviar ou escrever a mensagem em texto, por favor? 🙏');
          return;
        }
      }
      // Imagem
      const imagemMsg=msg.message?.imageMessage||body?.data?.message?.imageMessage;
      if(imagemMsg){
        midiaMime=imagemMsg.mimetype||'image/jpeg';
        console.log('imagemMsg detectado, mimetype:', midiaMime, 'messageId:', messageId);
        midiaBase64=body?.data?.media||body?.media||await baixarMidia(messageId);
        console.log('Imagem base64 obtida:', midiaBase64?'SIM ('+midiaBase64.length+' chars)':'NÃO');
        if(!midiaBase64){
          console.log('Imagem não baixada — avisando candidato');
          await enviarWA(telefone,'Recebi sua imagem, mas não consegui processá-la agora. Pode tentar reenviar, por favor? 🙏');
          return;
        }
      }
      // Documento (PDF)
      const docMsg=msg.message?.documentMessage||body?.data?.message?.documentMessage;
      if(docMsg){
        midiaMime=docMsg.mimetype||'application/pdf';
        console.log('docMsg detectado, mimetype:', midiaMime, 'messageId:', messageId);
        midiaBase64=body?.data?.media||body?.media||await baixarMidia(messageId);
        console.log('PDF base64 obtido:', midiaBase64?'SIM ('+midiaBase64.length+' chars)':'NÃO');
        if(!midiaBase64){
          console.log('PDF não baixado — pedindo foto ao candidato');
          await enviarWA(telefone,'Recebi seu documento! 📄 Para garantir a leitura correta, pode me enviar também como *foto* ou *imagem*? Fica mais fácil de visualizar os dados. 😊');
          return;
        }
      }
      if(!texto&&!midiaBase64) return;
      console.log(`Mensagem de ${telefone}: ${texto||'[mídia]'}`);
      const resposta=await processarMensagem(telefone,texto,midiaBase64,midiaMime);
      console.log('processarMensagem retornou:', resposta?`"${resposta.substring(0,150)}"`:'(vazio/null — nada será enviado)');
      if(resposta) await enviarWA(telefone,resposta);
    }catch(e){console.error('Erro webhook:',e);}
  });
});
// ── Webhook Lico (API oficial Meta via Lico) ─────────────────────────────────
// Eventos assinados (HMAC-SHA256). Resposta 2xx rápida; a IA roda depois.
const licoVistos=new Map();
function licoJaVisto(id){
  const agora=Date.now();
  for(const [k,v] of licoVistos){ if(agora-v>24*3600*1000) licoVistos.delete(k); }
  if(licoVistos.has(id)) return true;
  licoVistos.set(id,agora);
  return false;
}
const filasLico={};
function naFila(chave,fn){
  const ant=filasLico[chave]||Promise.resolve();
  const p=ant.catch(()=>{}).then(fn);
  filasLico[chave]=p;
  p.finally(()=>{ if(filasLico[chave]===p) delete filasLico[chave]; }).catch(()=>{});
  return p;
}
function licoVerificar(req){
  const key=process.env.LICO_SIGNING_KEY||'';
  if(!key) return {ok:false,codigo:503,motivo:'LICO_SIGNING_KEY ausente'};
  const raw=req.rawBody;
  if(!raw) return {ok:false,codigo:400,motivo:'corpo bruto ausente'};
  const ts=req.headers['x-lico-timestamp']||'';
  const delivery=req.headers['x-lico-delivery']||'';
  const sig=req.headers['x-lico-signature']||'';
  if(!/^\d{10}$/.test(ts)) return {ok:false,codigo:401,motivo:'timestamp inválido'};
  if(Math.abs(Date.now()/1000-Number(ts))>300) return {ok:false,codigo:401,motivo:'timestamp fora da janela de 300s'};
  if(!/^sha256=[0-9a-f]{64}$/i.test(sig)) return {ok:false,codigo:401,motivo:'assinatura em formato inválido'};
  const esperado=crypto.createHmac('sha256',key).update(ts+'.'+delivery+'.').update(raw).digest();
  const recebido=Buffer.from(sig.slice(7),'hex');
  if(recebido.length!==esperado.length||!crypto.timingSafeEqual(esperado,recebido)) return {ok:false,codigo:401,motivo:'assinatura não confere'};
  return {ok:true};
}
function textoTemplateLico(t){
  if(!t) return '';
  if(typeof t==='string') return t;
  return t.text||t.body||t.rendered||t.content||JSON.stringify(t);
}
function textoEstruturadoLico(s){
  if(!s) return '';
  if(typeof s==='string') return s;
  return s.text||s.title||s.reply_title||s.button_text||s.id||'';
}
async function licoBaixarMidia(eventId,tipo){
  const esperas=[0,2000,4000,8000,15000,20000];
  for(let i=0;i<esperas.length;i++){
    if(esperas[i]) await _sleep(esperas[i]);
    try{
      const r=await fetch(`${LICO_BASE}/media?event=${encodeURIComponent(eventId)}`,{headers:{'Authorization':`Bearer ${process.env.LICO_API_KEY}`}});
      if(r.status===425){console.log(`LICO_MIDIA ainda indisponível (tentativa ${i+1})`);continue;}
      if(!r.ok){console.error('LICO_MIDIA status',r.status);return null;}
      const buf=Buffer.from(await r.arrayBuffer());
      let mime=(r.headers.get('content-type')||'').split(';')[0].trim().toLowerCase();
      const prefixo=tipo==='audio'?'audio/':tipo==='image'?'image/':'';
      if(!mime||mime==='application/octet-stream'||(prefixo&&!mime.startsWith(prefixo))){
        mime=tipo==='audio'?'audio/ogg':tipo==='image'?'image/jpeg':'application/pdf';
      }
      console.log(`LICO_MIDIA OK ${tipo} ${mime} ${buf.length} bytes`);
      return {base64:buf.toString('base64'),mime};
    }catch(e){console.error('LICO_MIDIA erro:',e.message);}
  }
  return null;
}
async function processarEventoLico(ev,eventId){
  const tipoEv=ev.type||'';
  if(tipoEv==='integration.test'){console.log('LICO_TESTE recebido e validado — sem resposta no WhatsApp (correto).');return;}
  const m=ev.message||{};
  const numeroMarina=(process.env.NUMERO_MARINA||'').replace(/\D/g,'');
  // Mensagens enviadas (disparos/humano): servem só de contexto de campanha
  if(tipoEv==='message.sent'){
    const dest=String(m.to||'').replace(/\D/g,'');
    if(!dest) return;
    if(m.origin==='integration') return; // envio feito pela própria Marina
    if(m.integration_id&&process.env.LICO_INTEGRATION_ID&&m.integration_id===process.env.LICO_INTEGRATION_ID) return;
    const t=m.text||textoTemplateLico(m.template);
    if(t&&!foiEnviadoPorMarina(dest,t)) registrarContextoCampanha(dest,t);
    return;
  }
  if(tipoEv!=='message.received'){console.log('LICO_IGNORADO',tipoEv);return;}
  if(m.direction&&m.direction!=='inbound') return;
  if(m.origin&&m.origin!=='customer') return;
  const telefone=String(m.from||'').replace(/\D/g,'');
  if(!telefone){console.log('LICO sem telefone');return;}
  if(telefone===numeroMarina){console.log('MARINA_SELF');return;}
  let seq=0;
  const enviar=(txt)=>enviarWA(telefone,txt,{chave:`marina-${eventId}-${++seq}`,replyTo:m.provider_id||null});
  await naFila(telefone,async()=>{
    const tm=m.type||'';
    let texto='',midiaBase64=null,midiaMime=null;
    if(tm==='audio'||tm==='image'||tm==='document'){
      const midia=await licoBaixarMidia(eventId,tm);
      if(!midia){
        if(tm==='audio') await enviar('Recebi seu áudio, mas não consegui processá-lo agora. Pode tentar reenviar ou escrever a mensagem em texto, por favor? 🙏');
        else if(tm==='image') await enviar('Recebi sua imagem, mas não consegui processá-la agora. Pode tentar reenviar, por favor? 🙏');
        else await enviar('Recebi seu documento! 📄 Para garantir a leitura correta, pode me enviar também como *foto* ou *imagem*? Fica mais fácil de visualizar os dados. 😊');
        return;
      }
      midiaBase64=midia.base64;midiaMime=midia.mime;
    }else{
      texto=m.text||textoEstruturadoLico(m.structured)||'';
      if(!texto){console.log('LICO tipo sem texto, ignorado:',tm);return;}
    }
    console.log(`Mensagem de ${telefone}: ${texto||'['+tm+']'}`);
    const resposta=await processarMensagem(telefone,texto,midiaBase64,midiaMime);
    console.log('processarMensagem retornou:',resposta?`"${resposta.substring(0,150)}"`:'(vazio/null — nada será enviado)');
    if(resposta) await enviar(resposta);
  });
}
app.post('/lico',(req,res)=>{
  const v=licoVerificar(req);
  if(!v.ok){console.error('LICO_REJEITADO:',v.motivo);return res.status(v.codigo).json({erro:v.motivo});}
  res.status(200).json({ok:true});
  setImmediate(async()=>{
    try{
      const ev=req.body||{};
      const eventId=req.headers['x-lico-event']||ev.id||'';
      if(process.env.LICO_DEBUG!=='0') console.log('LICO_PAYLOAD:',JSON.stringify(ev).substring(0,700));
      if(!eventId){console.log('LICO sem id de evento');return;}
      if(licoJaVisto(eventId)){console.log('LICO_DUPLICADO',eventId);return;}
      await processarEventoLico(ev,eventId);
    }catch(e){console.error('Erro /lico:',e);}
  });
});
// ── Endpoint de consulta para o app ─────────────────────────────────────────
app.get('/candidatos', async(req,res)=>{
  const senha=req.headers['x-app-senha']||req.query.senha;
  if(senha!==process.env.APP_SENHA){return res.status(401).json({erro:'Não autorizado'});}
  try{
    const rA=await fetch(`${SUPA_URL}/rest/v1/candidatos_aprovados?select=*&order=aprovado_em.desc`,{headers:{'apikey':SUPA_KEY,'Authorization':`Bearer ${SUPA_KEY}`}});
    const rT=await fetch(`${SUPA_URL}/rest/v1/triagens?select=*&order=atualizado_em.desc`,{headers:{'apikey':SUPA_KEY,'Authorization':`Bearer ${SUPA_KEY}`}});
    res.json({aprovados:await rA.json(),triagens:await rT.json()});
  }catch(e){res.status(500).json({erro:e.message});}
});
// ── Login ────────────────────────────────────────────────────────────────────
app.post('/login',(req,res)=>{
  const {senha}=req.body||{};
  if(senha&&senha===process.env.APP_SENHA){res.json({ok:true});}
  else{res.status(401).json({ok:false});}
});
// ── Proxy Claude (para o app) ────────────────────────────────────────────────
app.post('/claude',async(req,res)=>{
  try{
    const r=await fetch('https://api.anthropic.com/v1/messages',{
      method:'POST',
      headers:{'Content-Type':'application/json','x-api-key':process.env.ANTHROPIC_API_KEY,'anthropic-version':'2023-06-01'},
      body:JSON.stringify(req.body)
    });
    const d=await r.json();
    res.json(d);
  }catch(e){res.status(500).json({error:e.message});}
});
// ── Status ───────────────────────────────────────────────────────────────────
app.get('/',(req,res)=>{
  res.json({status:'Hunters Manpower Webhook ativo!',versao:'4.2.0',modo_wa:MODO_WA(),lico:!!process.env.LICO_API_KEY&&!!process.env.LICO_SIGNING_KEY,supabase:!!SUPA_URL});
});
const PORT=process.env.PORT||3001;
app.listen(PORT,()=>console.log(`Webhook v4.2.0 rodando na porta ${PORT}`));