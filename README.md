# Mirapp's — API 0.1.4

Pacote do servidor Node.js/Express. Todos os arquivos ficam diretamente na raiz do ZIP.

## Render (Web Service)
- Build Command: `npm install`
- Start Command: `npm start`
- `DATABASE_URL`: connection string do Neon (mantenha a mesma base que já contém as contas e empresas).
- `JWT_SECRET`: segredo aleatório com pelo menos 32 caracteres (não altere ao atualizar, para não invalidar sessões).
- `APP_ORIGIN`: domínio exato do APP publicado como Static Site, por exemplo `https://NOME-DO-SITE.onrender.com`. Não coloque o endereço do servidor (`https://mirapp-s.onrender.com`) nesse campo. Sem `https://` adicional, sem caminho `/api` e sem barra final. São aceitos vários domínios separados por vírgula.
- `NODE_ENV=production`.

O APP já chama `https://mirapp-s.onrender.com/api`. No servidor, configure `APP_ORIGIN` com o domínio do site para liberar CORS e cookies de sessão entre APP e SERVER.

## Imagens e dados existentes
Esta versão adiciona colunas de perfil e uma tabela `media_assets` automaticamente na inicialização, sem apagar nem recriar as tabelas existentes. As fotos são guardadas como dados binários no PostgreSQL/Neon, não no disco temporário do Render. As imagens antigas por URL continuam válidas. Limite por imagem: 1,5 MB após compressão; formatos PNG, JPG e WebP.

Mantenha `DATABASE_URL` e `JWT_SECRET` atuais. Não envie `.env` nem credenciais ao GitHub.
