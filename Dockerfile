# syntax=docker/dockerfile:1

# ---------------------------------------------------------------------------
# Étape 1 : résolution des dépendances de production avec pnpm
# ---------------------------------------------------------------------------
# Node 22 est requis : pnpm 11 impose Node >= 22.13 (et Node 20 est EOL).
FROM node:22-alpine AS deps

# Corepack installe la version exacte de pnpm épinglée dans le champ
# "packageManager" de package.json, en vérifiant son hash SHA-512.
RUN corepack enable pnpm

WORKDIR /app

# pnpm-lock.yaml et pnpm-workspace.yaml sont indispensables ici :
# - le lockfile fige les versions exactes de tout l'arbre (--frozen-lockfile
#   échoue si package.json et le lockfile divergent, donc aucune résolution
#   « fraîche » n'est possible au moment du build) ;
# - pnpm-workspace.yaml porte la quarantaine minimumReleaseAge et le blocage
#   des scripts de cycle de vie (allowBuilds vide + strictDepBuilds).
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

# --frozen-lockfile : build reproductible, aucune version imprévue.
# --prod            : dépendances de production uniquement.
# node-linker=hoisted : arborescence node_modules plate (sans magasin virtuel
#                       ni liens symboliques), pour une copie fiable vers
#                       l'image finale.
# Le build ÉCHOUE si une dépendance tente d'exécuter un script d'installation :
# c'est le signal d'alarme voulu, ne pas le contourner avec --ignore-scripts.
RUN pnpm install --frozen-lockfile --prod --config.node-linker=hoisted

# ---------------------------------------------------------------------------
# Étape 2 : image d'exécution
# ---------------------------------------------------------------------------
FROM node:22-alpine AS runner

# Install git for repository cloning
RUN apk add --no-cache git

# Set production environment
ARG APP_VERSION=dev
ENV NODE_ENV=production
ENV PORT=3000
ENV CONFIG_PATH=/app/examples/schema.yaml
ENV APP_VERSION=${APP_VERSION}

# Create application directory
WORKDIR /app

# Dépendances déjà résolues et vérifiées à l'étape précédente.
# Ni pnpm ni npm ne sont présents dans l'image finale : aucune installation
# de paquet n'est possible à l'exécution.
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./

# Copy application source code
COPY server.js ./
COPY lib ./lib
COPY public ./public

# Copy default schema configuration
COPY examples ./examples

# Ensure the config folder has appropriate permissions so that if mounted it can be accessed
RUN chmod -R 755 /app

# Create a writable directory for Git clone (owned by node user)
RUN mkdir -p /app/git-repos && chown node:node /app/git-repos

# Run as non-root user for security in Kubernetes
USER node

# Expose server port
EXPOSE 3000

# Health check instructions for Docker
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "const http = require('http'); http.get('http://localhost:' + (process.env.PORT || 3000) + '/healthz', (res) => { process.exit(res.statusCode === 200 ? 0 : 1); }).on('error', () => { process.exit(1); });"

# Start application
CMD ["node", "server.js"]
