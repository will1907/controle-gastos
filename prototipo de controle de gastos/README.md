# Meu Bolso

Protótipo responsivo para controle de gastos, inspirado na imagem fornecida. A interface permite cadastrar entradas e gastos, navegar pelos meses, filtrar e buscar lançamentos, excluir itens e acompanhar o saldo e os totais por categoria e local.

## Executar com Docker

```sh
docker compose up --build
```

Acesse http://localhost:3000. Os dados ficam no volume Docker `meu-bolso-data`.

## Executar localmente

Requer Node.js 20 ou superior.

```sh
npm ci
npm start
```

Abra http://localhost:3000. Sem `DATABASE_URL`, a API grava os dados em arquivos na pasta `DATA_DIR` (por padrão, `data/`). Se `DATABASE_URL` estiver definida, usa PostgreSQL.

## Publicar no Render

O repositório inclui `render.yaml` para criar o serviço Docker e o PostgreSQL como recursos de um Blueprint:

1. Envie este projeto para um repositório GitHub.
2. No Render, selecione **New → Blueprint** e conecte o repositório.
3. Revise os recursos descritos pelo Blueprint e confirme. Ele cria o app web e um PostgreSQL na região Ohio.
4. O Blueprint liga o app ao banco pela variável `DATABASE_URL`, usando a conexão privada do Render. Não é necessário copiar a senha do banco para o código.
5. Aguarde o deploy ficar como **Live** e abra a URL do serviço para criar uma conta.

O app web está configurado no plano gratuito e pode adormecer quando fica sem uso. O PostgreSQL está configurado no menor plano pago disponível com 1 GB de armazenamento, para manter contas, senhas com hash, sessões, perfis, configurações e lançamentos. Confira o valor que o Render mostra antes de confirmar a criação. O Postgres gratuito expira após 30 dias, por isso não foi usado para guardar esses dados. Na primeira inicialização, o app cria as tabelas automaticamente.

### Conectar manualmente a um PostgreSQL existente

Se preferir criar o banco separadamente, crie um PostgreSQL no Render na mesma região do app, abra a página do banco e copie a **Internal Database URL**. Na página do serviço web, vá a **Environment → Add Environment Variable**, use `DATABASE_URL` como chave e cole a URL como valor. Salve e faça um novo deploy. Não publique essa URL em GitHub nem em arquivos do projeto. Se usar o Blueprint incluído, pule este procedimento manual: o Render define a variável automaticamente.

## Contas

O cadastro pede somente nome de usuário e senha. O nome precisa ter de 3 a 32 caracteres (letras sem acento, números, ponto, hífen ou sublinhado). A senha precisa conter pelo menos seis algarismos e um símbolo. As senhas são guardadas como hashes scrypt com salt individual; as sessões são guardadas no banco e usam cookies `HttpOnly` e `SameSite`. Na tela de login, **Manter logado neste aparelho** mantém a sessão por 30 dias; sem a opção, a sessão dura até 12 horas e o cookie termina ao fechar o navegador.

No botão **Ciclo**, cada conta pode escolher o dia de início e fechamento do período de saldo. O dia de fechamento abre o período seguinte; por exemplo, dia 5 inclui lançamentos a partir do dia 5 até antes do dia 5 do próximo mês. Compras parceladas são contabilizadas na data mensal de cada parcela.

## Parcelas

Compras no crédito são registradas pelo valor total e número de parcelas. O extrato, o saldo e os resumos contam uma parcela por mês, começando no mês da compra; o painel de dívidas diminui o saldo e as parcelas restantes conforme o mês selecionado avança. Remover a compra do extrato exclui o plano de parcelas inteiro.

## API

- `GET /api/health`
- `GET /api/auth/session`
- `POST /api/auth/register` e `POST /api/auth/login` com `username`, `password` e `remember` opcional
- `POST /api/auth/logout`
- `GET /api/settings` e `PUT /api/settings` para consultar e guardar o dia do ciclo financeiro
- `GET /api/profiles` e `POST /api/profiles` para listar e criar perfis
- `DELETE /api/profiles/:id` para remover um perfil e seus lançamentos; o perfil principal de cada conta é protegido
- `GET /api/transactions?month=AAAA-MM&profileId=ID`
- `POST /api/transactions` com `type`, `description`, `location`, `category`, `payment`, `amount` e `date`; para gastos no crédito, informe também `installments` (2 a 48)
- `DELETE /api/transactions/:id`

Ao criar a primeira conta, os lançamentos iniciais de novembro de 2026 ficam associados a ela.
