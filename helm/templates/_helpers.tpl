{{/*
Nom complet de la release
*/}}
{{- define "formatter.fullname" -}}
{{- if .Values.fullnameOverride }}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- $name := default .Chart.Name .Values.nameOverride }}
{{- if contains $name .Release.Name }}
{{- .Release.Name | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" }}
{{- end }}
{{- end }}
{{- end }}

{{/*
Nom du chart
*/}}
{{- define "formatter.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/*
Labels standards
*/}}
{{- define "formatter.labels" -}}
helm.sh/chart: {{ include "formatter.chart" . }}
{{ include "formatter.selectorLabels" . }}
{{- if .Chart.AppVersion }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
{{- end }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end }}

{{/*
Selector labels
*/}}
{{- define "formatter.selectorLabels" -}}
app.kubernetes.io/name: {{ include "formatter.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}

{{/*
Chart name + version
*/}}
{{- define "formatter.chart" -}}
{{- printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/*
Image tag (fallback vers appVersion)
*/}}
{{- define "formatter.imageTag" -}}
{{- .Values.image.tag | default .Chart.AppVersion }}
{{- end }}

{{/*
Couche projets Git activée ? Renvoie une chaîne non vide si oui.
Échoue explicitement si elle est demandée sans aucune déclaration de forge,
plutôt que de déployer une application où le bouton « Projets » reste masqué.
*/}}
{{- define "formatter.projectsEnabled" -}}
{{- $gp := .Values.app.gitProviders | default dict }}
{{- if $gp.enabled }}
  {{- $existing := $gp.existingConfigMap | default dict }}
  {{- if or $gp.providers $existing.name }}
    {{- true }}
  {{- else }}
    {{- fail "app.gitProviders.enabled vaut true mais aucune forge n'est déclarée : renseignez app.gitProviders.providers ou app.gitProviders.existingConfigMap.name." }}
  {{- end }}
{{- end }}
{{- end }}

{{/*
Nom du ConfigMap portant la déclaration des forges, et clé associée.
*/}}
{{- define "formatter.providersConfigMapName" -}}
{{- $existing := (.Values.app.gitProviders | default dict).existingConfigMap | default dict }}
{{- $existing.name | default (printf "%s-git-providers" (include "formatter.fullname" .)) }}
{{- end }}

{{- define "formatter.providersKey" -}}
{{- $existing := (.Values.app.gitProviders | default dict).existingConfigMap | default dict }}
{{- if $existing.name }}
{{- $existing.key | default "providers.yml" }}
{{- else }}
{{- "providers.yml" }}
{{- end }}
{{- end }}

{{/*
Variable d'environnement portant le secret client OAuth d'une forge.

L'application ne lit ce secret que depuis l'environnement : le nom de la
variable est donc dérivé de l'identifiant de la forge, pour n'avoir à déclarer
que le Secret qui la porte. Prend le provider comme contexte.
*/}}
{{- define "formatter.oauthSecretEnv" -}}
{{- $oauth := .oauth | default dict }}
{{- if $oauth.clientSecretEnv }}
{{- $oauth.clientSecretEnv }}
{{- else }}
{{- printf "OAUTH_CLIENT_SECRET_%s" (regexReplaceAll "[^A-Z0-9]" (.id | upper) "_") }}
{{- end }}
{{- end }}

{{/*
Nom du Secret portant SESSION_SECRET, et clé associée.
*/}}
{{- define "formatter.sessionSecretName" -}}
{{- $existing := ((.Values.app.gitProviders | default dict).session | default dict).existingSecret | default dict }}
{{- $existing.name | default (printf "%s-session" (include "formatter.fullname" .)) }}
{{- end }}

{{- define "formatter.sessionSecretKey" -}}
{{- $existing := ((.Values.app.gitProviders | default dict).session | default dict).existingSecret | default dict }}
{{- if $existing.name }}
{{- $existing.key | default "SESSION_SECRET" }}
{{- else }}
{{- "SESSION_SECRET" }}
{{- end }}
{{- end }}

{{/*
Valeur de SESSION_SECRET à écrire dans le Secret géré par le chart.

Ordre de résolution :
  1. la valeur fournie explicitement dans les values ;
  2. la valeur déjà présente dans le cluster, pour qu'un `helm upgrade`
     n'invalide pas les sessions en cours ;
  3. une clé aléatoire, générée à la première installation.

Ne doit être appelé qu'une seule fois par rendu (secret-session.yaml) : deux
appels produiraient deux valeurs aléatoires différentes. Le Deployment doit
donc référencer le Secret via secretKeyRef, jamais cette valeur.
*/}}
{{- define "formatter.sessionSecretValue" -}}
{{- $session := (.Values.app.gitProviders | default dict).session | default dict }}
{{- if $session.secret }}
{{- $session.secret }}
{{- else }}
{{- $name := include "formatter.sessionSecretName" . }}
{{- $current := lookup "v1" "Secret" .Release.Namespace $name }}
{{- $data := (and $current $current.data) | default dict }}
{{- $stored := index $data "SESSION_SECRET" | default "" }}
{{- if $stored }}
{{- $stored | b64dec }}
{{- else }}
{{- randAlphaNum 48 }}
{{- end }}
{{- end }}
{{- end }}
