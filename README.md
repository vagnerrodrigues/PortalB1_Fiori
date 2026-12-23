# Portal B1

Portal web modular sobre o SAP Business One. É um núcleo único (login, empresas, acesso, auditoria) e módulos que se ligam por cliente. Front SAPUI5 (Fiori, tema Horizon) e BFF em Node.js na frente do Service Layer.

**Princípio:** zero UDF/UDT. Regras de negócio, alçadas e permissões ficam no B1. O portal é só a interface.

```
SAPUI5 (webapp/)  →  Núcleo Node (server/)  →  Service Layer B1  →  HANA / SQL
                        ├─ core/      login, sessão, empresas, acesso por módulo, auditoria, SQLQueries
                        └─ modules/   compras · despesas · parceiros · relatorios  (cada um: rotas + adaptador SL + mock)
```

## Módulos

| Módulo | O que faz | Objetos nativos B1 |
|---|---|---|
| **Compras** | Solicitação → cotação online → oferta → pedido, contratos guarda-chuva e aprovação de todos os documentos | PurchaseRequests (OPRQ), PurchaseQuotations (OPQT), PurchaseOrders (OPOR), BlanketAgreements (OOAT), Drafts (ODRF), ApprovalRequests (OWDD) |
| **Parceiros de negócio** | Consulta de clientes/fornecedores/leads (nome, código ou CNPJ/CPF), detalhe com endereços e contatos, cadastro de Lead com consulta à Receita e bloqueio de duplicidade | BusinessPartners (OCRD), BPFiscalTaxIDCollection (CRD7), BPAddresses (CRD1), ContactEmployees (OCPR) |
| **Despesas** | Prestação de contas/reembolso: data, categoria, descrição, valor, centro de custo e comprovantes. Vai como solicitação de compra de **serviço**, com conta contábil por categoria, pelo mesmo procedimento de autorização de Compras | PurchaseRequests (DocType dDocument_Service), Attachments2 |
| **Relatórios** | Catálogo com filtros, totais e exportação CSV (Excel pt-BR). Relatórios extras por cliente via JSON, sem programar | SQLQueries (consulta registrada no B1, só SELECT) |
| **Moedas** (administradores) | Busca a PTAX do Banco Central todo dia e grava a taxa de câmbio no SAP (USD e outras moedas) | SBOBobService_SetCurrencyRate / GetCurrencyRate (ORTT), Currencies (OCRN) |

Relatórios padrão: contas a receber em aberto, contas a pagar em aberto, vendas por cliente, compras por fornecedor, solicitações em aberto, estoque por depósito.

## Compras: ciclo completo

| Tela | Quem vê | O que faz no B1 |
|---|---|---|
| Nova solicitação / Solicitações de compra | todos com acesso a Compras | OPRQ (retida em rascunho se houver procedimento de autorização) |
| **Mesa de consolidação** | compradores | Junta linhas em aberto de várias **Solicitações (OPRQ)** do mesmo item e filial; gera a cotação online ou **um Pedido (OPOR)** com uma linha por solicitação de origem (`BaseType 1470000113`) |
| **Cotações online** | compradores | Uma **Oferta de compra (OPQT)** por fornecedor, com base nas linhas da solicitação (`BaseType 1470000113`) |
| Ofertas de compra | compradores | Lista e detalhe das OPQT |
| Pedidos de compra | compradores | OPOR manual, a partir da oferta vencedora (`BaseType 540000006`) ou consumindo contrato (`AgreementNo`) |
| Contratos guarda-chuva | compradores | BlanketAgreements: criar, suspender, encerrar, acompanhar o consumo (planejado × consumido × saldo) |
| Aprovações de compras | aprovadores | Solicitação, oferta e pedido, pelos Procedimentos de Autorização nativos |

**Compradores:** configure em `tenants.json`. Sem essa regra, todo mundo que acessa Compras vê as telas de comprador. Superusuário sempre vê.
```json
"moduleAccess": { "compras": { "departments": [1, 2, 4], "buyers": { "departments": [4], "users": ["joao"] } } }
```

### Cotação online, passo a passo
1. O comprador escolhe as linhas das solicitações em aberto (ou itens avulsos), os fornecedores e o prazo.
2. Para cada fornecedor, o portal cria a Oferta de compra no B1 e envia por e-mail um **link exclusivo** (`/cotacao/<token>`). Sem e-mail no cadastro do fornecedor (campo E-mail do PN), dá para copiar o link e mandar por WhatsApp.
3. O fornecedor informa preço, entrega, condição de pagamento, frete e validade, **sem login**. Também pode marcar "não tenho este item" ou declinar. Itens iguais vindos de solicitações diferentes aparecem somados e são cotados uma vez só.
4. A resposta é gravada na Oferta de compra (preço, `ShipDate`, `DocDueDate` = validade, `NumAtCard` = nº da proposta, condições em `Comments`) **com a sessão do comprador**, quando ele abre o mapa ou clica em "Atualizar SAP". O portal não guarda senha de usuário técnico do B1.
5. **Mapa de cotação:** mostra o menor preço por item, o melhor fornecedor único e o ganho de dividir a compra. O comprador escolhe o vencedor de cada item e também pode lançar propostas recebidas por telefone ou PDF.
6. **Gerar pedidos:** cria um pedido por fornecedor vencedor, copiado da oferta, e fecha as ofertas de quem não ganhou nenhum item. Pedido acima da alçada vai para aprovação normalmente.

**Critério de recomendação** no mapa e no botão *Comparar* de cada item:
- **Menor preço:** o menor preço unitário.
- **Entrega mais rápida:** o menor prazo em dias a partir de hoje.
- **Equilíbrio preço × prazo:** 60% preço + 40% prazo, cada um comparado ao melhor do item. O prazo tem folga de 7 dias, para 1 ou 2 dias de diferença não pesarem mais que o preço.

As propostas recebem selos (*Menor preço*, *Mais rápida*, *Recomendada*) e uma nota de 0 a 100. *Aplicar recomendação* escolhe o recomendado em todos os itens. A barra mostra o total, o prazo médio e o nº de fornecedores de cada critério.

**Recebimento de mercadorias** (tile *Recebimento de mercadorias* e botão *Receber mercadorias* no pedido):
- A lista mostra os pedidos em aberto, com os atrasados primeiro.
- Na tela de recebimento, o almoxarifado informa, por linha: a quantidade recebida (parcial ou total), o depósito e o lote/validade quando o item controla lote. Informa também o nº da NF (`NumAtCard`), observações e anexos (PDF/XML da NF).
- Gera o **Recebimento de mercadorias (OPDN)** copiado do pedido (`BaseType 22`). O saldo continua em aberto no pedido, e o procedimento de autorização, se houver, vale igual.
- Itens com nº de série continuam sendo recebidos no SAP.
- **Quem recebe:** `moduleAccess.compras.receivers { "departments": [...], "users": [...] }`, além dos compradores. Sem regra de compradores nem de recebedores, todos que acessam Compras recebem.
- **CFOP no recebimento:** o portal copia CFOP e Utilização da linha do pedido. Se o pedido não tiver CFOP, usa `defaults.cfopEntrada` do `tenants.json` (`dentro`/`fora` comparando a UF do fornecedor com a da filial; `padrao` quando a UF não é encontrada). Sem nenhum dos dois, o recebimento é barrado com mensagem em português.

### Mesa de consolidação

Tile *Mesa de consolidação* (compradores). Agrupa as linhas em aberto das solicitações por **filial + item** (o pedido do B1 tem uma filial só) e mostra, por item:
- demanda somada, nº de solicitações e solicitantes, necessidade mais cedo e urgência (atrasada, urgente, no prazo; "dá para esperar até…" quando há folga);
- preço de referência: contrato vigente, senão o último preço pago (fornecedor e data), e o melhor preço dos últimos 12 meses;
- **fator de volume** (demanda ÷ quantidade média por pedido no histórico): argumento para pedir desconto;
- sugestão: **consumir contrato** (contrato ativo cobre a demanda), **pedido ao habitual** (um fornecedor só no histórico) ou **cotar**;
- o porquê, no detalhe: solicitações de origem (dá para desmarcar linhas) e quem já vendeu o item, com último e médio preço.

Aba *Por fornecedor*: quantos itens um pedido único para o fornecedor sugerido cobre. *Selecionar itens* marca todos de uma vez.

Ações:
- **Cotar com fornecedores:** abre a nova cotação online com as linhas escolhidas e os fornecedores que já venderam os itens. Itens iguais de solicitações diferentes aparecem somados para o fornecedor.
- **Gerar pedido consolidado:** um Pedido de compra no SAP com uma linha por linha de solicitação (`BaseType 1470000113 / BaseEntry / BaseLine`) e o preço negociado pelo comprador (`UnitPrice`). As solicitações são baixadas pelo próprio B1 e a aprovação segue o procedimento de autorização. Linha que já está numa cotação online ativa não vai para pedido direto (o pedido sai pela cotação).

**Pasta de anexos do SAP inacessível (mensagem 131-102):** quando a solicitação tem anexo e o Service Layer não alcança a pasta de anexos (*Configurações gerais › Caminho*), copiar da solicitação falha. O portal então gera a oferta de compra (cotação online) e o pedido consolidado **sem vínculo de base**, com a solicitação de origem no texto da linha (`Solic. 123`), e ele mesmo encerra as solicitações quando o pedido sai (ou reserva até o rascunho em aprovação virar pedido). A correção definitiva é configurar a pasta de anexos acessível ao servidor do Service Layer.

Linhas criadas sem vínculo de base recebem os campos fiscais assim (o de baixo ganha): 1) da linha da solicitação de origem (código de imposto, utilização, CFOP); 2) os da reforma tributária (CST de CBS/IBS, classificação) do **último pedido de compra do mesmo item** já aceito pelo SAP, ou do pedido mais recente; 3) opcional, `tenants.json → defaults.lineDefaults` com nomes de campo do Service Layer (ex.: `{ "CSTforCBS": "000", "CSTforIBS": "000" }`). Evita o erro `[DocumentLines.CSTforCBS] Linked value 00 does not exist`, sem configuração manual. Os campos usados aparecem no log (`oferta sem vínculo, campos fiscais por linha`).

**Contrato guarda-chuva no pedido consolidado:** ao escolher o fornecedor, o portal procura os contratos vigentes dele. Item coberto vem marcado *Consumir contrato N (saldo X)*: a linha leva `AgreementNo`/`AgreementRowNumber` (junto com o vínculo da solicitação) e o preço do contrato. O servidor confere contrato vigente, mesmo fornecedor, item no contrato e saldo para a quantidade somada do item. Contrato sem saldo suficiente aparece como aviso e o item vai sem contrato.

**Como as linhas vão para o pedido** (`tenants.json → defaults.consolidation.lineMode`):

| Modo | No pedido do SAP | Baixa das solicitações | Centro de custo |
|---|---|---|---|
| `linked` (padrão) | Uma linha por linha de solicitação, com vínculo nativo (`BaseType 1470000113`) | Automática pelo B1 | O de cada solicitação |
| `merged` | **Uma linha por item** (soma as solicitações; separa só por depósito). Origem no texto da linha (`Solic. 51, 52`) | O portal encerra no SAP (`Close` se a solicitação foi atendida inteira; senão `LineStatus = bost_Close` nas linhas) | Só quando é o mesmo em todas |
| `choose` | O comprador escolhe no pedido | Conforme a escolha | Conforme a escolha |

Em `merged`, a quantidade é sempre o saldo inteiro de cada linha (o portal encerra a linha). Se o pedido ficar em aprovação, as solicitações ficam **reservadas** (não entram em outro pedido) e só são encerradas quando o rascunho vira pedido. Se ele for reprovado, elas voltam para a mesa. A reserva fica em `data/consolidation/<empresa>/`. A demonstração usa `choose`.

Leituras: linhas abertas (mesma SQLQuery `PB_PR_OPEN_LINES` da cotação), histórico de preços `PB_PO_ITEM_PRICES` (OPOR/POR1, 12 meses, 10 min em cache por empresa; sem SQL liberado, lê os pedidos por OData, limitado) e contratos ativos. Nada é gravado no portal. Parâmetros opcionais em `tenants.json → defaults.consolidation`: `lineMode` (acima), `windowDays` (folga para "dá para esperar", padrão 7), `soonDays` (urgente, padrão 7), `historyMonths` (padrão 12).

API: `GET /api/m/compras/consolidation[?branch=&refresh=1]` e `POST /api/m/compras/consolidation/order { cardCode, dueDate, mode?, numAtCard?, comments?, lines: [{ prEntry, prLine, quantity?, unitPrice }] }`.

**Mapa de relações** (no detalhe de solicitação, oferta e pedido): mostra, em cards ligados por setas, a cadeia solicitação → cotação online → ofertas → pedido → recebimento → nota fiscal/devolução, mais o contrato guarda-chuva consumido. Clique no card para abrir o documento. Usa vínculos nativos: `BaseType/BaseEntry` para trás. Para frente, busca todas as cópias com filtro nas linhas de destino (`DocumentLines/any(...)`); se o SL não aceitar, usa `TargetType/TargetAbsEntry`, que guarda só a última cópia. Usa também `AgreementNo` e a cotação do portal. Limite de 25 documentos por mapa.

**Painel de compras** (tela inicial, para compradores), por ano:
- compras no ano, com barras por mês;
- pedidos em aberto e atrasados (entrega vencida);
- economia das cotações adjudicadas: média das propostas − preço escolhido, × quantidade;
- contratos ativos, com consumo e os que vencem em 60 dias;
- maiores fornecedores.

O painel fica 10 min em cache por empresa e carrega depois dos contadores, para não disputar a fila da sessão do SL.

O que fica no portal (`data/rfq/<empresa>/`) é só o convite, o token, o status das respostas e a escolha do vencedor. Preços e documentos ficam no B1. **Inclua a pasta `data` no backup.**

**Publicação:** para o fornecedor abrir o link, publique na internet **apenas** a rota `/cotacao/*` e `/api/public/*` (com HTTPS) e preencha o **Endereço público** em Configurações. O resto do portal pode continuar só na rede interna.

## Beto — inteligência de suprimentos (etapas 1–3a)

Módulo `beto` (`server/modules/beto`, tela *Beto* no menu). Arquitetura completa em `docs/BETO-ARCHITECTURE.md`.

- **O Beto recomenda, a pessoa decide, o portal executa.** O Beto não escreve no SAP: aceitar uma recomendação só abre a tela existente (ex.: Pedidos de compra). Um teste automatizado falha se algum arquivo do Beto referenciar escrita no Service Layer.
- **Leitura do SAP (etapa 2):** em *Beto › Dados do SAP*, o administrador cadastra o usuário de leitura (decisão D2: `manager`). A senha fica cifrada e nunca volta para a tela. *Testar conexão* mostra, por tabela, se a leitura é por SQL (rápido) ou por OData (mais lento).
- **Espelho analítico:** cópia de leitura, incremental por `UpdateDate`, de pedidos de compra (OPOR/POR1), fornecedores (OCRD) e itens de compra (OITM), mais o retrato das linhas em aberto das solicitações de compra (OPRQ/PRQ1, relido inteiro a cada sincronização). A carga inicial traz os pedidos abertos e os últimos 24 meses. Usa SQLQueries `PB_BETO_*`; se o SL recusar a tabela, cai para OData GET. Para acelerar, libere `OPOR`, `POR1`, `OCRD`, `OITM`, `OPRQ` e `PRQ1` no `b1s_sqltable.conf`.
- **Skills:**
  - **S1 `late-po-triage`:** pedidos atrasados por faixa (30/90/180 dias), com o valor em aberto.
  - **S2 `fiscal-data-quality`:** linhas de pedido sem CFOP, fornecedores sem UF e itens de compra sem depósito padrão.
  - **S12 `pr-consolidation`:** mesmo item pedido em várias solicitações abertas (mesma filial), com o último preço pago, o valor estimado e o fator de volume. Aceitar abre a *Mesa de consolidação*. Parâmetros: `minRequests` (2), `minValue` (0), `maxItems` (10), `historyMonths` (12).
  
  As skills leem só o espelho. Ainda não há IA generativa (decisão D4).
- **Chat do Beto (etapa 3a, sem IA):** botão *Beto* no cabeçalho abre um painel lateral. Ao abrir, o Beto faz o resumo do dia (recomendações, pedidos atrasados, saldo em aberto, aprovações). Responde, por regras e sobre um **catálogo fechado de consultas** somente leitura no espelho: principal fornecedor (ano, mês, mês passado, últimos N meses), gasto no período, pedidos atrasados e em aberto, pendências de cadastro, recomendações e resumo de um fornecedor pelo nome ou código. Toda resposta mostra a fonte e a data da última sincronização. Consultas de valores e fornecedores são do time de compras; quem não tem o módulo Beto não vê o botão. Cada pergunta entra na auditoria encadeada (`CHAT_ASK`). Quando o modelo de linguagem entrar (D4), ele só substitui o entendimento da pergunta: consultas e permissões continuam as mesmas. API: `POST /api/m/beto/chat { message }` ou `{ intent: "briefing" }`.
- **Execução:** no SAP real, *Executar agora* e *Sincronizar agora* rodam em segundo plano (resposta 202) e a tela se atualiza sozinha.
- **Repositório:** SQLite nativo do Node (`node:sqlite`, Node ≥ 22.13), um arquivo por empresa em `data/beto/<empresa>.db`. Inclua no backup.
- **Auditoria:** tabela só de inserção (UPDATE/DELETE bloqueados) e encadeada por hash SHA-256. A integridade aparece na tela e em `GET /api/m/beto/health`.
- **Habilitar (opt-in):** inclua `"beto"` em `tenants.json → modules`. Perfis:
```json
"moduleAccess": { "beto": { "departments": [4], "deciders": { "departments": [4] }, "admins": { "users": ["gerente"] } } }
```
  Quem vê o módulo segue `departments`/`users`. **deciders** aceitam, rejeitam ou adiam (com motivo obrigatório para rejeitar/adiar). **admins** executam manualmente e configuram skills e agenda. O superusuário do B1 é sempre admin.
- **Agenda:** desligada por padrão. Liga por empresa com `PUT /api/m/beto/schedule { enabled, time: "06:00" }`. `BETO_SCHEDULER=0` desliga o agendador no processo.
- **API:** `/api/m/beto/` `health`, `me`, `counters`, `recommendations[/:id[/decision]]`, `runs`, `skills[/:id]`, `schedule`, `audit`, `connection[/test]`, `warehouse`, `sync`.

## Moedas — câmbio PTAX no SAP

Vem em todas as empresas, visível só para administradores: superusuário do B1 ou usuários listados em `tenants.json > moduleAccess.moedas.users`. Nada é gravado no SAP até configurar o usuário e ligar a atualização automática (ou clicar em *Atualizar agora*).

- **Fonte:** API pública PTAX do Banco Central (`olinda.bcb.gov.br`), boletim de **fechamento**, cotação de **venda** (ou compra). O servidor do portal precisa de saída HTTPS para esse endereço.
- **Gravação:** `SBOBobService_SetCurrencyRate` com um usuário do SAP próprio para isso (Moedas › Configuração; senha cifrada como as demais).
- **Taxa de cada dia:** *PTAX do próprio dia* (padrão; sai por volta das 13h, então a agenda começa às 13:30) ou *PTAX do dia útil anterior* (D+1, a taxa já existe desde 0h).
- **Fins de semana e feriados:** repete a última PTAX publicada (desligável). Dia útil sem PTAX até o horário limite (padrão 18:00) é tratado como feriado.
- **Taxa já lançada à mão no SAP:** mantida e marcada como "Mantida", a menos que *Sobrescrever* esteja ligado.
- **Recuperação:** cada execução confere os últimos 7 dias; dias com o portal fora do ar são preenchidos na execução seguinte.
- **Agenda:** a partir do horário, roda até concluir o dia, com nova tentativa a cada 30 min. `MOEDAS_SCHEDULER=0` desliga. Histórico em `data/moedas/<empresa>/`; execução manual registrada no `audit.log`.

## Assistente de IA (MCP)

O portal é um servidor **MCP** (Model Context Protocol) em `/mcp`: Claude, Copilot, ChatGPT e agentes da **Joule** (Joule Studio) conversam com o SAP B1 através dele.

- **Ligar:** Configurações do portal > Geral > *Assistentes de IA (MCP)*. Sem isso, a tela e o `/mcp` ficam desligados.
- **Conectar:** cada usuário abre **Assistente de IA**, gera um token pessoal (confirmando a senha do B1), escolhe *Somente consulta* ou *Consulta e ações* e a validade (30 a 365 dias). A tela mostra o comando pronto para Claude Code e a configuração do Claude Desktop.
- **Identidade:** o assistente age **com o usuário B1 da pessoa**, com as mesmas permissões e alçadas. A senha fica cifrada (AES-256-GCM, `config/secret.key`) e é apagada ao revogar. Do token, só o hash é gravado (`data/ai-tokens`).
- **Ferramentas:** aprovações pendentes, ver documento, aprovar/reprovar, minhas solicitações, buscar itens, criar solicitação, pedidos, cotações e mapa, contratos, relatórios. Elas respeitam o acesso por módulo e o perfil de comprador; ações só com token de escopo *ações*. Tudo fica na auditoria com `"via":"mcp"`.
- **Joule:** no Joule Studio (SAP Build/BTP), cadastre este MCP por um Destination apontando para `https://<portal>/mcp`, via Cloud Connector se o portal for interno, com o cabeçalho `Authorization: Bearer <token>`.
- **Publicação:** para assistentes na nuvem (claude.ai, Copilot, Joule), o `/mcp` precisa estar acessível por HTTPS. Para Claude Desktop/Code na rede da empresa, basta o endereço interno.

## Anexos (nativos do B1)

Solicitação de compra e Despesas aceitam até 5 arquivos de até 10 MB (PDF, imagens, XML, Office, ZIP). O portal grava no objeto **Attachments2** e vincula ao documento pelo `AttachmentEntry`, que aparece na aba **Anexos** do client B1 e acompanha o rascunho quando ele vira documento.

**Pré-requisito:** a pasta de anexos precisa estar definida em *Parametrizações gerais › Caminho*, e o **Service Layer precisa ter permissão de gravação nela**. Em B1 HANA o SL roda em Linux, então a pasta tem que estar montada no servidor do SL.

## Despesas: configuração

```json
"expenseCategories": [
  { "code": "KM",   "name": "Quilometragem", "account": "<Code da conta no plano de contas>" },
  { "code": "REF",  "name": "Refeição",      "account": "..." },
  { "code": "OUT",  "name": "Outras despesas" }
],
"expenseRequireAttachment": true
```

Categoria sem `account` faz o usuário escolher a conta contábil na tela. As aprovações de despesas aparecem em **Compras › Aprovações pendentes**, porque o objeto do B1 é o mesmo, então o aprovador precisa de acesso ao módulo Compras.

## Acesso por usuário (dados nativos do OUSR)

- Superusuário do B1 vê todos os módulos contratados pela empresa.
- Os demais usuários são filtrados por **Departamento** e/ou código de usuário (`moduleAccess` no `tenants.json`).
- A API bloqueia o módulo (403) e a tela também. Toda ação roda com o usuário B1 da pessoa, então as autorizações do próprio B1 continuam valendo.

## Configurações do portal (tile "Configurações do portal")

Só aparece para **superusuário do B1** (ou para quem estiver em `moduleAccess.admin.users`). É por empresa e fica em `config/settings/<empresa>.json`.

| Aba | O que configura |
|---|---|
| **Geral** | Nome do portal (substitui "Portal B1" no login, no cabeçalho e nos e-mails) e o endereço público, usado nos links dos e-mails |
| **E-mail** | Servidor SMTP com os presets Microsoft 365 (smtp.office365.com:587 STARTTLS), Gmail (smtp.gmail.com:465 SSL) e Outro. Tem o botão **Salvar e enviar teste** |
| **Notificações** | Liga/desliga cada etapa: aprovação pendente (vai para o aprovador), aprovada, reprovada e gerada no SAP (vão para o solicitante) |

- Os destinatários vêm do campo **E-mail do usuário no B1** (OUSR). Usuário sem e-mail não recebe.
- A senha do SMTP fica gravada criptografada (AES-256-GCM) com a chave `config/secret.key`, que é gerada na primeira execução. **Faça backup desse arquivo**: sem ele, será preciso digitar a senha de novo.
- O envio acontece em segundo plano. Se o e-mail falhar, a operação no B1 não é afetada, e a falha vai para o log e para a auditoria (`EMAIL`).
- No Microsoft 365, a conta remetente precisa ter o *SMTP AUTH* habilitado. No Gmail, é preciso usar uma *senha de app*.
- No modo demo (mock), os e-mails não saem: eles ficam em `logs/outbox/*.html`.

## Idiomas (português, inglês e espanhol)

O portal segue o **idioma do cadastro do usuário no SAP B1** (*Gestão > Definição > Geral > Usuários*, campo Idioma; `OUSR.Language`). Não há escolha de idioma no portal: para mudar, altere no SAP e entre de novo.

| Idioma no SAP | Portal |
|---|---|
| Português / Português (Brasil) | Português |
| English (todas as variantes) | Inglês |
| Español (todas as variantes) | Espanhol |
| Qualquer outro | `defaultLanguage` do `tenants.json` (`pt`, `en` ou `es`); sem ele, português |

Como funciona:
- **Login:** o núcleo lê `Users(<InternalKey>)?$select=LanguageCode` no Service Layer. Se a versão do SL não expuser o campo, o login segue no idioma padrão (nunca falha por isso).
- **Interface (SAPUI5):** textos em `webapp/i18n/i18n_<pt|en|es>.properties`. O servidor grava o cookie `pb_lang` no login e o `index.html` carrega o SAPUI5 já no idioma (datas, números e meses no formato do idioma). Antes do primeiro login vale o idioma do navegador.
- **Mensagens do servidor** (validações, erros do SAP traduzidos, menus, relatórios, indicadores, achados do Beto): o código continua em português e a tradução acontece na saída da API, por dicionário (`server/i18n/messages.js`). Mensagem sem tradução sai em português.
- **Página da cotação (fornecedor):** o fornecedor não é usuário do SAP, então vale o idioma do navegador dele.
- **Moeda:** continua R$ (BRL) em todos os idiomas. CSV de relatórios: `;` e vírgula decimal em pt/es; `,` e ponto decimal em en.
- **Ainda em português:** e-mails de notificação e convite de cotação, e as respostas da conversa com o Beto (chat).

**Texto novo?** Na interface, crie a chave nos 4 arquivos `i18n*.properties`. No servidor, inclua a frase em `server/i18n/messages.js`. O teste `server/test/i18n.test.js` (no `npm test`) falha se faltar chave ou se os placeholders `{0}` não baterem.

**Demo:** `buyer` (inglês) e `compras` (espanhol), senha 1234.

## Celular e tablet (responsividade)

Regras globais, valem para qualquer tela nova sem configuração:

- **Tabelas** (`webapp/model/responsiveTables.js`, instalado no `Component`): no celular, a 1ª coluna e o valor à direita ficam; as demais viram linhas abaixo do registro. Em qualquer tamanho, se uma coluna ficar espremida (< 64px) pelo conteúdo real, as secundárias descem. Exceção por tabela: `class="pbNoAutoPopin"`.
- **Campos de digitação com 16px no toque** (`components.css`): abaixo disso o iPhone amplia a página ao focar e a tela parece cortada.
- **Nada alarga a página**: textos longos quebram, mídia não passa da largura.

Verificação automática (celular 390/360px e tablet 820px, todas as telas + painel do Beto, com nomes e valores longos simulados):

```bash
MOCK=1 PORT=3099 node server/index.js &
npm run check:mobile -- http://localhost:3099 /tmp/prints   # sai com erro se algo cortar, espremer ou der zoom
```

## Rodar a demo (sem SAP)

```bash
npm install
npm run dev:mock        # http://localhost:8080
npm test                # testes ponta a ponta (mock)
```

| Usuário (senha 1234) | Vê |
|---|---|
| `requisitante` | Compras + Despesas + Relatórios |
| `comercial` | Despesas + Parceiros + Relatórios |
| `comprador` | Compras completo (cotação online, ofertas, pedidos, contratos) + Despesas + Relatórios |
| `aprovador` | Tudo (superusuário) e aprova as solicitações |

## Produção

- **Windows Server:** `deploy/windows/LEIA-ME.md` (serviço Windows + IIS com HTTPS)
- **Outros ambientes:** `cp config/tenants.example.json config/tenants.json`, preencher e rodar `npm start` atrás de HTTPS com `COOKIE_SECURE=1`

### Desempenho
- Conexões com o Service Layer são reaproveitadas (keep-alive) e compactadas (gzip).
- Busca de itens: consulta direta ao SAP. O catálogo em memória (`ITEM_CACHE=1`) fica desligado por padrão: o Service Layer atende as chamadas de uma mesma sessão em fila, e carregar o catálogo travava as outras telas do usuário.
- As linhas abertas das solicitações (cotação) vêm de uma única consulta SQLQueries (`PB_PR_OPEN_LINES`).
- Aprovações (contador, lista de pendentes, histórico) leem OWDD/WDD1 via SQLQueries (`PB_APPR_*`), filtrando pelo aprovador. O objeto `ApprovalRequests` do SL levou 9,6 s numa chamada no B1 10.0 testado. Se o SL recusar essas tabelas, o log mostra `SQL de aprovações indisponível` e o portal volta ao OData: libere `OWDD` e `WDD1` no `b1s_sqltable.conf`.
- Chamadas ao SL acima de 1,5 s (`SL_SLOW_MS`) aparecem no log (`logs\portal.out.log` quando instalado pelo `atualizar.ps1`; `logs\service.log` no serviço NSSM) como `[data hora] [sl] lento: … ms`; rotas do portal acima de 2 s (`API_SLOW_MS`) aparecem como `[data hora] [api] lento: … ms`. Resumo por rota (quantidade, média, p95, máximo): `deploy\windows\diagnostico-lentidao.ps1` (opção `-Desde 2026-12-09`).
- Sem OWDD/WDD1 liberadas no `b1s_sqltable.conf`, as aprovações pendentes são lidas uma vez por empresa (páginas de 500, cache de 2 min com atualização em segundo plano; `APPR_CACHE_MS`, `SL_APPR_PAGE`), e o tile de aprovações da tela inicial chega assim que fica pronto, sem segurar os demais.
- Pedidos do ano (painel inicial e Indicadores) usam um cache compartilhado por empresa (10 min; ano anterior 6 h), com atualização em segundo plano e leituras simultâneas unificadas. Buscas de itens e fornecedores ficam em cache por 2 min.

## Adicionar um módulo novo

1. Criar `server/modules/<id>/index.js` exportando `{ id, title, tiles, createRouter }` + adaptadores `sl.js` / `mock.js`
2. Registrar o id em `server/index.js` (`registry`)
3. Criar as telas em `webapp/modules/<id>/` e as rotas `<id>.<tela>` no `manifest.json`

O launchpad, o controle de acesso e a auditoria já funcionam para o módulo novo sem mais código.

## Itens a validar na PoC com o primeiro cliente

1. **Retorno do Service Layer ao disparar a aprovação. Validado no B1 10.0 (SL 1000321):** o SL responde "No matching records found (ODBC -2028)" e grava o rascunho (ODRF); o adaptador detecta o rascunho novo e segue o fluxo de aprovação.
   - **Centro de custo:** a linha usa regra de distribuição (OOCR). O centro padrão `Centr_z` não tem regra e também gera -2028, por isso o portal lista `DistributionRules`.
2. **SQLQueries.** Confirmar se o SL do cliente aceita criar consultas com o usuário logado (permissão), a sintaxe de parâmetros (`ParamList`) e GROUP BY na versão instalada.
3. **Licenciamento / acesso indireto.** Confirmar com a SAP a licença mínima por perfil de usuário do portal.
4. **Multi-filial.** Validado no B1 10.0: com filiais ativas, a solicitação exige `BPL_IDAssignedToInvoice` (sem ela o SL devolve -2028). O portal pede a filial, escolhe a série da filial via `SeriesService_GetDocumentSeries` e filtra os depósitos da filial.
5. **CRD7 (CNPJ).** No B1 10.0 testado, o SL recusa SQL na CRD7 ("Table 'CRD7' not accessible"). A checagem de duplicidade tenta, nessa ordem: SQLQueries na CRD7 → filtro `BPFiscalTaxIDCollection/any` → `FederalTaxID`. Para a checagem mais precisa, libere a CRD7 no `b1s_sqltable.conf` do Service Layer. A consulta à Receita (BrasilAPI) roda independente da checagem.
6. **Cotação / pedido / contrato (a validar no B1 real):** criação da OPQT com base na OPRQ e preço 0; PATCH das linhas da oferta com a resposta; cópia oferta → pedido; campos do `BlanketAgreements` (`AgreementMethod`, `Status`, `BlanketAgreements_ItemsLines`, `CumulativeQuantity`) e o vínculo `AgreementNo`/`AgreementRowNumber` na linha do pedido. O agrupamento nativo do relatório "Comparação de ofertas de compra" (Nº do grupo) não é preenchido: a comparação fica no mapa do portal.

## Identidade visual (white-label)

Cores, logo e nome vêm de `config/branding.json` (modelo em `branding.example.json`). A logo fica em `config/brand/`. Cada empresa pode ter a sua marca com `"branding": { ... }` no `tenants.json`. Sem configuração, o portal usa a identidade Blue Ocean (azul-marinho #070070, azul da onda #035DD0 e logo oficial) sobre o tema SAP Horizon.
