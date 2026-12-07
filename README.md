# Assistente virtual no WhatsApp

Um assistente virtual que vive num número de WhatsApp próprio. A função principal
é **analisar as mensagens dos grupos e decidir o que fazer com elas**: avisar
alguém, encaminhar para outro grupo ou responder no próprio grupo, conforme as
regras que as pessoas combinam com ele pelo chat. Ele também conversa sobre
qualquer assunto, resume grupos e responde o que foi combinado.

Ele é feito para **gastar poucos tokens** e para **se comportar como gente**
(lê, demora um pouco, fica "digitando..."), reduzindo o risco de banimento.

O "cérebro" é um modelo de IA chamado pela **API do OpenCode**. Conexão com o
WhatsApp: [Baileys](https://github.com/WhiskeySockets/Baileys) (não-oficial).

> Use um **chip/número só para o assistente**. A Baileys é não-oficial e o
> WhatsApp pode bloquear contas que usem automação. A humanização reduz o risco,
> mas não elimina.

## Analisar mensagens e decidir (regras)

Qualquer pessoa cria regras conversando, no privado ou no grupo:

- "sempre que alguém pedir orçamento no grupo da loja, encaminha pro grupo Vendas"
- "me avisa se falarem de problema de manutenção no grupo da loja"
- "no grupo do condomínio, se perguntarem o horário da piscina, responde que é das 8h às 22h"

A partir daí, de tempos em tempos, o assistente analisa as mensagens novas do
grupo e decide sozinho, seguindo as regras:

| Decisão | O que acontece |
|---|---|
| **avisar** | manda mensagem no privado para quem criou a regra |
| **encaminhar** | manda para outro grupo (ou número, se quem criou for o admin) |
| **responder** | responde no próprio grupo |
| nada | se nenhuma regra se aplica, fica quieto |

Para ver ou tirar regras: "quais regras tem no grupo da loja?", "tira a regra 2
da loja". Só quem criou a regra (ou o admin) pode tirar.

## Economia de tokens

Medido com o `muse-ember-1.0`:

| Técnica | Efeito |
|---|---|
| Raciocínio `minimal` (`REASONING_EFFORT`) | **−73% a −86%** de tokens por chamada: quase tudo que o modelo gastava era "pensamento" interno |
| Análise em lote | Nunca analisa mensagem por mensagem: junta 15 mensagens ou espera 5 min de silêncio, e só em grupos com regra |
| Filtro de ruído | "kkk", "ok", 👍, "bom dia galera" não vão para a IA. Lote só de ruído nem chama a IA |
| "ok"/"valeu" no privado | O assistente só marca como lido, sem chamar a IA (como uma pessoa faria) |
| Memória longa **caveman** sob demanda | Só quando alguém consulta um grupo com mais de `COMPACT_AT` mensagens, as antigas viram uma memória telegráfica, reenviada no lugar de centenas de mensagens. Grupo que ninguém consulta não gasta nada |
| Transcrição compacta | Data só quando muda o dia, hora curta, mensagens enormes cortadas |
| Prompts enxutos | Instruções curtas e histórico curto (8 falas) |
| Limite por pessoa | `RATE_LIMIT_PER_HOUR` (30) e `ANALYSIS_ACTIONS_PER_HOUR` (6) |

O caveman fica só no que é guardado e reutilizado. Nas respostas para as pessoas
ele não é usado, porque deixaria o assistente com cara de robô e, nesse modelo,
gasta mais "raciocínio" para escrever.

O terminal mostra quanto cada chamada gastou:
`[uso] conversa: entrada 408 | saída 221 (raciocínio 149) | sessão: 1 chamadas, 629 tokens, US$ 0.0002`

## Humanização (anti-banimento)

- Espera um pouco antes de ler e marca como lida, em vez de responder no mesmo segundo.
- Fica "digitando..." enquanto a IA pensa, por um tempo proporcional ao tamanho da resposta (`TYPING_CPS`).
- Respostas longas vão em até 3 mensagens, com pausa entre elas.
- Intervalo mínimo entre envios no número todo, sem rajadas.
- Aparece online só quando está respondendo (`markOnlineOnConnect: false`) e se identifica como WhatsApp Desktop no Windows.
- Sem prefixo de robô. Se perguntarem, diz que é um assistente virtual.

## Tom de voz

Tom normal e educado, sem emoji e sem gíria, com respostas o mais curtas possível: direto ao ponto, sem saudações longas nem despedidas. Resumos saem só com o essencial, em tópicos. O código também remove qualquer emoji antes de enviar.

## Como as pessoas usam

**No privado:** qualquer pessoa manda mensagem e conversa normalmente. Cada pessoa tem a própria conversa.

**Consultar um grupo:** é só pedir direto, sem nenhum passo antes. Por exemplo:
"olhe o grupo de orçamentos de bataguasu e me fale os orçamentos resumido". O
assistente já tem as mensagens guardadas e acha o grupo mesmo com o nome escrito
diferente ("bataguasu" → "Orçamentos Bataguassu"). Se o nome bater com mais de um
grupo, ele pergunta qual.

**Nos grupos:** adicione o número do assistente. Ele só responde quando é chamado:
começando a mensagem com o nome dele ("Assistente, ..."), marcando com @ ou
respondendo a uma mensagem dele. As regras de análise funcionam sem ninguém chamar.

## Privacidade e permissões

- Qualquer pessoa que fala com o assistente pode consultar **todos os grupos em que o robô está**, mesmo sem participar deles.
- Ações automáticas rodam com as permissões de quem criou a regra.
- O assistente guarda as mensagens de **todos** os grupos em que está (até `MAX_MESSAGES` por grupo) em `data/memoria.json`.
- Mandar para **número avulso** só o administrador (`OWNER_NUMBER`) pode pedir. Para grupos, qualquer membro, e a mensagem sai com "a pedido de ...".

## Histórico dos grupos

No pareamento, o assistente pede ao celular o histórico recente dos grupos (chega
uma vez só) e guarda tudo. Se o número já foi pareado antes e você quer esse
histórico, apague `auth/` e pareie de novo.

## Instalação (PC Windows)

Requisitos: Node.js 20+ (https://nodejs.org), uma chave da API do OpenCode e um
celular com o WhatsApp do número do assistente.

```powershell
copy .env.example .env
notepad .env
```

Preencha `OPENCODE_API_KEY` (os outros têm valor padrão). Por padrão o assistente usa o
9router em `http://localhost:20128/v1` com o modelo grátis `oc/deepseek-v4.1-flash-free`.

```powershell
npm install
npm start
```

Se o PowerShell disser que "a execução de scripts foi desabilitada", use os
equivalentes que não dependem de script `.ps1`:

```powershell
npm.cmd install
```

```powershell
node --env-file=.env index.js
```

Escaneie o QR code do terminal no celular do assistente: WhatsApp → Configurações
→ Aparelhos conectados → Conectar um aparelho. A sessão fica em `auth/`.

## Arquivos

- `index.js`: conexão, quando responder, permissões, ações e decisões automáticas.
- `analyzer.js`: análise das mensagens novas por regras, em lote.
- `humanizer.js`: ritmo humano (ler, digitar, pausas, fila de envio).
- `economy.js`: filtros de ruído, transcrição compacta e memória caveman.
- `brain.js`: personalidade e prompt da conversa.
- `memory.js`: grupos, participantes, mensagens, memória longa e regras (`data/memoria.json`).
- `util.js`: detectar quando chamaram o assistente, identificar pessoas, limites.
- `opencode.js`: chamada à API com raciocínio mínimo, novas tentativas e contador de tokens.

## Solução de problemas

- **"Defina OPENCODE_API_KEY no .env"**: a chave não foi preenchida.
- **"API do OpenCode respondeu 401/403"**: chave errada ou sem acesso ao modelo.
- **"API do OpenCode respondeu 400/404"**: confira `OPENCODE_API_URL` e o nome do modelo.
- **Não responde no grupo**: comece a mensagem com o nome do assistente (`BOT_NAME`) ou marque com @.
- **Regra não dispara na hora**: é proposital; a análise roda em lote (`ANALYZE_BATCH`/`ANALYZE_IDLE_MIN`).
- **Sessão encerrada no celular**: apague a pasta `auth/` e rode `npm start` de novo.

## Rodar num PC Windows dedicado (ex: PC velho)

Arquivos prontos, sem precisar de PowerShell:

- `instalar.bat`: instala as dependências e o 9router (IA grátis via `localhost:20128`).
- `iniciar.bat`: sobe o 9router se precisar e roda o assistente, reiniciando sozinho se ele cair.
- `iniciar-com-o-windows.bat` / `parar-de-iniciar-com-o-windows.bat`: liga/desliga o início automático.

Passo a passo completo em `INSTALAR-NO-PC-VELHO.txt`. O `.env` não vai para o
repositório (tem a chave da API): copie o `.env.example` para `.env` e preencha.
