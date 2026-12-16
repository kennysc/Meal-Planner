# Déploiement avec Docker Compose

GitHub Actions publie les images Linux `amd64` et `arm64` dans GitHub Container Registry après les vérifications pour chaque push sur `main`. Les images reçoivent les étiquettes `latest` et `sha-<commit>`.

Sur le serveur, copiez [compose.production.yml](../compose.production.yml) dans un répertoire dédié. Aucun dépôt ni environnement Node n’est requis sur le serveur. Créez un fichier `.env` à côté de Compose. Pour une nouvelle base, générez une valeur avec `openssl rand -hex 24`.

```dotenv
POSTGRES_PASSWORD=replace-with-your-hex-password
MEALPLANNER_PORT=3000
```

Si le paquet GHCR est privé, authentifiez le moteur Docker auprès de `ghcr.io` avec un jeton qui peut lire le paquet. Lancez ensuite Compose.

```bash
docker compose -f compose.production.yml up -d --pull always
docker compose -f compose.production.yml ps
```

L’application écoute sur le port 3000 par défaut. Seul le port de l’application est publié. Le conteneur applique le schéma Prisma au démarrage. Les données sont stockées dans le volume PostgreSQL `postgres_data`. La même commande récupère et démarre les mises à jour. Pour épingler une révision, ajoutez `MEALPLANNER_IMAGE=ghcr.io/kennysc/meal-planner:sha-<commit>` au fichier `.env`.

Avant de reprendre une base existante, faites une sauvegarde. Conservez le même projet Compose et le même volume, puis renseignez le mot de passe de la base existante. L’application conserve les recettes, semaines et listes existantes. Un repas enregistré uniquement avec un titre reçoit une recette liée la première fois que le nouveau planificateur charge les données.

Saisissez le mot de passe PostgreSQL tel quel dans `.env`. Placez-le entre apostrophes s’il contient `$` pour que Compose lise le caractère littéralement. L’application encode le mot de passe lorsqu’elle construit l’URL de connexion à Prisma.

Pour activer **Recettes → Importer une recette**, créez une [clé API dans Google AI Studio](https://aistudio.google.com/apikey) et ajoutez `GEMINI_API_KEY` au fichier `.env` du serveur. Recréez le conteneur de l’application pour charger la clé. L’importation envoie les photos ou le lien public à Gemini 3.8 Flash. Elle utilise le quota gratuit si le projet Gemini y est admissible. Google peut utiliser les données soumises au niveau gratuit pour améliorer ses produits. Consultez la [tarification de Gemini](https://aistudio.google.com/docs/pricing).

Si votre proxy impose un délai de réponse, prévoyez au moins 120 secondes pour `POST /api/planner/recipe-import`. L’importation d’un lien accorde jusqu’à 110 secondes à Gemini.

Pour remplacer l’ancien Compose à deux conteneurs applicatifs, arrêtez ses services `frontend` et `backend` avant de démarrer la production afin de libérer le port 3000. Gardez la base et son volume.

## Ajouter le planificateur à une pile Compose existante

Utilisez [compose.integrated.yml](../compose.integrated.yml). Copiez les deux services `mealplanner-app` et `mealplanner-db` sous le bloc `services` existant, puis ajoutez `mealplanner_postgres_data` au bloc `volumes`. Vous pouvez aussi garder les fichiers séparés et utiliser `docker compose -f docker-compose.yml -f compose.integrated.yml up -d --pull always mealplanner-app`.

Ajoutez `MEALPLANNER_POSTGRES_PASSWORD` au fichier `.env` de votre pile. Générez la valeur avec `openssl rand -hex 24` pour une nouvelle base. Le fichier intégré publie l’application sur le port 3001. Si ce port est occupé, remplacez `3001` dans la ligne `3001:4000` par un port libre. Un proxy qui partage le réseau Compose peut joindre l’application à `http://mealplanner-app:4000`.

## Installation sur un appareil

Servez l’application en HTTPS derrière votre DNS et votre proxy. L’instance est un espace partagé et les utilisateurs qui y ont accès peuvent modifier les données. Pour un accès hors de votre réseau privé, protégez l’accès avec votre proxy ou votre VPN.

Si le proxy HTTPS se trouve directement sur le serveur, vous pouvez limiter le port HTTP au serveur. Avec le fichier de production autonome, ajoutez `MEALPLANNER_BIND=127.0.0.1` au fichier `.env`. Avec le fichier intégré, utilisez `127.0.0.1:3001:4000` pour le mappage de port.

- Sur iPhone ou iPad, ouvrez le site dans Safari, puis utilisez **Partager → Sur l’écran d’accueil** et **Ouvrir comme app web**.
- Sur Android, ouvrez le site dans Chrome et utilisez **Installer l’application** dans le menu.
- L’icône d’impression du planificateur ouvre un aperçu. L’icône d’impression dans l’aperçu ouvre le dialogue système, qui permet d’enregistrer un PDF.
