# Plan : RIFF agnostique, Claude Code d'abord, Astra en reviewer

Date : 2026-10-02 (révisé le même jour)

Statut : proposition. Ce document n'autorise aucune implémentation, aucun renommage de dépôt GitHub et aucune migration de projet. Il précise et réordonne le [plan agnostique du 15 septembre](agnostic-riff-plan.md).

## Décisions déjà prises

- **Le RIFF Claude d'origine est retiré.** Sa façon de prompter est dépassée. Ce dépôt devient la seule base, pour tous les hôtes.
- **Le nom `riff-codex` disparaît.** Le framework reprend le nom RIFF. Ça remplace la règle du 15 septembre qui gardait les anciens noms.
- **Claude Code devient l'hôte principal maintenant**, avec Opus 5.5 pour construire.
- **GPT-6 Astra fait les reviews adversariales**, via la CLI Codex.
- **Le basculement doit rester réversible** : revenir à OpenAI ou passer à un modèle open source si l'un d'eux redevient meilleur, et faire tourner RIFF dans d'autres hôtes comme Pi ou Command Code.
- **Chaîne de reviewers** : Astra, sinon Sol (si le plan OpenAI à 20 $ n'inclut pas Astra), sinon un modèle Claude dans une session fraîche. Ça vaut pour les quatre types de review.
- **Premier vrai projet migré** : un projet personnel sans phase active.

## Ce qui change par rapport au plan du 15 septembre

Le plan agnostique reste la référence d'architecture : un cœur commun, de petites intégrations d'hôte, des profils de modèles configurables. Quatre choses bougent :

1. Claude Code n'est plus le « deuxième environnement à prouver » : c'est le premier.
2. Le reviewer devient un rôle à part, joué de préférence par une **autre famille de modèles** que celle qui construit.
3. Le prompting est réécrit, pas seulement adapté (voir plus bas).
4. Le renommage et la migration des projets existants entrent dans le périmètre.

## Le principe : un modèle construit, un autre attaque

Avec la configuration actuelle, Opus construit et Astra attaque. La même logique s'applique si on inverse plus tard (Astra ou un modèle open source construit, Opus review).

| Moment RIFF | Qui fait le travail | Qui review |
| --- | --- | --- |
| `start` et `evolve` : dossier ou plan d'évolution | Opus 5.5 `medium`, `high` pour l'architecture | Astra, review `discovery` adversariale |
| `wave` : implémentation | Opus 5.5 `medium`, qui délègue les paquets parallèles à des sous-agents | Astra, reviews `functional` et `security` sur le candidat figé |
| Fin de version | Opus 5.5 | Astra, review `delivery` |
| `quick` | Sonnet 5.5 `medium` | Astra `medium`, une passe |
| `debug` difficile | Opus 5.5 `high` | Optionnel : seconde hypothèse d'Astra |
| Exploration en lecture seule | Sonnet 5.5 ou Haiku 4.5 | Aucune |

Ce sont des hypothèses de départ, à confirmer pendant le pilote.

## La nouvelle façon de prompter

Source : [vidéo sur Opus 5.5](https://youtu.be/51Eb4EtGqrI). Ce qu'on en retient pour RIFF :

| Constat | Ce que ça change dans RIFF |
| --- | --- |
| Opus est régulier, pas besoin de le tenir par la main | Les skills disent le **but**, la **condition de fin** et **comment vérifier**, puis laissent faire. Les longues listes de « never » disparaissent quand la CLI applique déjà la règle. |
| `medium` par défaut, `high` ou `xhigh` si la tâche le justifie ; éviter `low` et `max` | Les profils séparent modèle et effort. `medium` partout par défaut. `max` est absent. `low` est réservé à l'exploration en lecture seule, à confirmer au pilote. |
| Dire clairement quand la tâche est finie | Chaque phase du roadmap porte un `done_when` explicite, transmis tel quel à l'agent. |
| Dire comment vérifier, ne pas laisser deviner | Chaque phase porte une méthode de vérification : commandes de test, parcours dans un vrai navigateur, captures attendues. Les skills le répètent comme partie de l'implémentation, pas comme une étape optionnelle. |
| En front, dire précisément ce qu'on ne veut pas | `taste.md` devient une liste concrète d'interdits et de choix (exemple : pas de dégradés violets, pas de petits sur-titres au-dessus des titres), relue avant chaque phase UI. |
| Encourager l'orchestration de sous-agents | `wave` invite explicitement à déléguer les paquets complexes ou parallèles, avec le modèle et l'effort du profil. |
| Lui donner des tâches ambitieuses | Les phases peuvent être plus grosses sous Opus. En mode `loop`, une wave enchaîne les phases prêtes sans micro-pilotage. |

**Deux couches distinctes**, pour que la réversibilité tienne :

- **Le contrat commun**, appliqué par la CLI et le hook Git : candidat figé, validation exécutée, reviews indépendantes, blocage sur HIGH ou CRITICAL. Il ne dépend d'aucun modèle. C'est ce qui permet d'alléger les prompts sans affaiblir la sécurité.
- **Un style de prompt par profil de modèle**, court et versionné :
  - `autonomous` (Opus et modèles comparables) : but, condition de fin, vérification, délégation encouragée, peu d'interdits.
  - `guarded` (Astra en construction, la plupart des modèles open source) : périmètre explicite, conditions d'arrêt, rappels d'étapes, interdits listés. La vidéo note qu'Astra a tendance à déborder du périmètre ou à s'arrêter trop tôt.

Le style se choisit par profil. Si OpenAI redevient meilleur, on change le profil `primary`, et son style suit automatiquement.

## Plusieurs hôtes : ce que chacun doit fournir

Un hôte est l'outil dans lequel l'agent travaille : Claude Code, Codex, Pi, Command Code. RIFF s'appuie sur le plus petit dénominateur commun et dégrade proprement quand une fonction manque.

| Besoin | Socle commun | Claude Code | Codex | Pi | Command Code |
| --- | --- | --- | --- | --- | --- |
| Instructions de projet | Pointeur court généré | `CLAUDE.md` | `AGENTS.md` | `AGENTS.md` | à vérifier |
| Skills RIFF | Format Agent Skills (`SKILL.md`) | oui | oui | oui | oui (`cmd skills`) |
| Règles bloquantes | CLI `riff` et hook Git pre-commit | + hooks natifs | + hooks natifs | + extensions TS | à vérifier |
| Mode sans interface pour reviewer | Gabarit de commande | `claude -p` | `codex exec` | `pi -p` | mode headless |
| Modèle et effort par sous-agent | Profils | natif (frontmatter) | outil de lancement | à vérifier | à vérifier |

Les colonnes Pi et Command Code viennent d'une première lecture de leur documentation ([pi.dev](http://pi.dev/), [npm pi-coding-agent](https://www.npmjs.com/package/@mariozechner/pi-coding-agent), [commandcode.ai](https://commandcode.ai/docs)). Rien n'est vérifié en pratique.

Chaque hôte reçoit un niveau de support affiché : **vérifié**, **limité** (avec les fonctions manquantes nommées) ou **non vérifié**. Une review exigée mais impossible bloque la phase, comme aujourd'hui.

## Le pont de review

C'est la brique nouvelle principale, conçue générique dès le départ :

```text
riff review run --type functional --phase phase-2
```

1. Vérifie que le candidat est figé et calcule son identité.
2. Construit le prompt depuis un gabarit par type de review, avec les critères d'acceptation, le `done_when` et le diff. Le cadrage est adversarial : contester l'approche et les hypothèses, pas seulement chercher des bugs.
3. Lance le reviewer configuré en lecture seule, sans session persistante, avec une sortie structurée. Avec Astra : `codex exec -m gpt-6-astra -c model_reasoning_effort=… -s read-only --ephemeral --output-schema …`.
4. Convertit la sortie en artefact de review RIFF, avec une identité réelle (`codex:gpt-6-astra@high` et la version de la CLI).
5. Rend la main à l'agent, qui corrige puis enregistre le reçu avec les commandes existantes.

Règles de la boucle :

- 3 tours maximum pour un dossier ou un plan d'évolution, le budget de correction existant pour une phase.
- Un finding HIGH ou CRITICAL non résolu bloque. L'agent qui construit ne peut pas l'écarter seul.
- Un désaccord sur un finding moins grave se règle par une justification dans les observations.
- Une nouvelle review porte toujours sur un nouveau candidat.
- Le reviewer doit être d'une autre famille de modèles que l'agent principal quand c'est disponible. Sinon, c'est un agent frais de la même famille, signalé comme tel.
- Le pont essaie la chaîne dans l'ordre (Astra, Sol, Claude frais). Il passe au suivant seulement sur une indisponibilité réelle (modèle absent du plan, quota, CLI déconnectée), jamais parce qu'une review est négative. Le reçu indique le reviewer qui a vraiment tourné et pourquoi les précédents ont été sautés. Le dashboard affiche une review « même famille » différemment.
- L'identifiant exact de Sol et la disponibilité de chaque modèle sur ton plan se vérifient au moment de la config, pas en avance.

La règle actuelle « jamais de `codex exec` imbriqué » devient : « jamais d'hôte qui se relance lui-même pour travailler ». Un appel à un autre hôte, en lecture seule et uniquement pour le rôle reviewer, passe par ce pont.

## Configuration

Forme indicative. Le schéma exact se décide en phase 2 :

```yaml
host: claude-code
roles:
  primary: { model: opus,   effort: medium, style: autonomous }
  deep:    { model: opus,   effort: high,   style: autonomous }
  quick:   { model: sonnet, effort: medium, style: autonomous }
  explore: { model: sonnet, effort: low }
reviewers:
  chain:                      # essayés dans l'ordre, sur indisponibilité seulement
    - { via: codex,  model: gpt-6-astra }
    - { via: codex,  model: gpt-6-sol }       # identifiant exact à vérifier
    - { via: claude, model: opus, fresh: true }
  effort:
    default: medium
    security: high
    delivery: high
compaction:
  window: 400000              # voir la section compaction
```

Revenir à OpenAI revient à écrire `host: codex`, `primary: { model: gpt-6-astra, style: guarded }` et `reviewers.default: { via: claude, model: opus }`, sans toucher aux skills ni à l'état des projets.

## Compaction pendant les waves autonomes

Constat : sous Codex, le contexte de 278K et sa compaction suffisaient pour enchaîner les phases dans une seule fenêtre. Sous Claude Code, Opus 5.5 a 1M de contexte natif et ne compacte par défaut que vers 967K. C'est trop tard : plus le contexte est long, plus il coûte cher et plus le modèle se disperse.

Le réglage existe nativement (doc officielle [model-config](https://code.claude.com/docs/en/model-config#set-the-auto-compact-window)) :

- `/autocompact 400k` dans une session : enregistré dans tes réglages utilisateur (`autoCompactWindow`) et appliqué aux sessions suivantes ;
- `claude --autocompact 400k` pour un seul lancement ;
- `CLAUDE_CODE_AUTO_COMPACT_WINDOW=400000` en variable d'environnement, prioritaire sur tout le reste (nombre entier uniquement, pas `400k`).

Avec ce réglage, la compaction se déclenche à 400K au lieu de 967K. Le seuil est volontairement au-dessus de celui du mod auto-handoff (300K) : le handoff passe en premier, et la compaction reste un filet de sécurité si le handoff échoue ou est interrompu. Le handoff consomme lui-même 20 à 30K tokens, d'où la marge. La jauge du status line reste calculée sur 1M, donc elle n'indique plus quand ça compactera.

Ce que RIFF ajoute pour ne pas dépendre de la qualité de la compaction :

- **Réglage posé par l'installation** : `riff init --host claude-code` écrit `autoCompactWindow` dans les réglages du projet (à vérifier : la doc montre le réglage utilisateur, le niveau projet reste à confirmer). `doctor` signale une fenêtre à 967K.
- **Reprise après compaction** : un hook Claude Code au redémarrage après compaction réinjecte le contexte de la phase active (`riff wave context` et le dernier `checkpoint`) : phase, candidat, checks déjà passés, findings ouverts, prochaine action. Ce principe existe déjà avec les checkpoints de phase ; il devient automatique.
- **Consignes de compaction** dans le pointeur `CLAUDE.md` : ce qu'il faut garder (phase active, décisions, findings non résolus), ce qu'on peut jeter (sorties de tests déjà enregistrées, fichiers relus).
- **Moins de contexte consommé au départ** : les sous-agents prennent l'exploration et les paquets parallèles, et seul leur résumé revient dans la session principale. C'est la façon de travailler recommandée pour Opus, et la meilleure protection contre une compaction ratée.

Sur la qualité comparée à celle d'OpenAI, je n'ai pas de preuve dans un sens ou dans l'autre. Le pilote doit la mesurer : une wave qui traverse au moins deux compactions doit reprendre sans refaire un check déjà enregistré, sans perdre un finding et sans dévier de la phase. Si ça ne tient pas, le repli est de terminer chaque phase par un checkpoint et de démarrer la suivante dans une session neuve, ce que l'état RIFF permet déjà.

## Renommage et migration

Les projets suivants ont un état `.riff-codex-state/`, sans compter ce dépôt :

- 7 dans `Ian-projects`,
- 1 dans `clients-projects`,
- 9 dans `personal-projects`.

Proposition :

- **Produit** : RIFF. **Commande** : `riff`. `riff-codex` reste un alias pendant la transition.
- **Dossiers projet** : nouveaux noms neutres, choisis pour ne pas entrer en collision avec les chemins de l'ancien RIFF Claude (`.riff-state/` et apparentés) dans les vieux projets.
- **Migration** : versionnée, avec sauvegarde. Elle se déclenche par `riff resync` dans chaque projet, uniquement quand aucune phase n'est active. La CLI lit l'ancien dossier tant que la migration n'est pas faite. Aucune migration en masse.
- **GitHub** : archiver `alexadark/riff` (renommé, par exemple, en `riff-legacy`), puis renommer `alexadark/riff-codex` en `alexadark/riff`. Ça demande ton accord explicite au moment de le faire.

## Séquence proposée

Pas de durée : complexité pour l'agent et poids de validation pour toi.

| Phase | Résultat observable | Complexité agent | Validation par toi |
| --- | --- | --- | --- |
| 0. Inventaire et décisions | Chaque dépendance Codex (installation, hooks, `AGENTS.md`, `.agents/skills`, vocabulaire « Codex » dans 28 fichiers de skills et références) a un propriétaire : cœur, hôte ou profil. Noms des dossiers choisis. | Faible | Faible : trancher les questions ouvertes |
| 1. Cœur neutre et renommage | La commande `riff` fonctionne, l'alias aussi. Un projet de test migre avec sauvegarde, et l'ancien état reste lisible. Les tests existants passent. | Moyenne (beaucoup de chemins, migration à sécuriser) | Faible |
| 2. Nouveau prompting et profils | Skills réécrits selon « but, condition de fin, vérification ». `done_when` et méthode de vérification par phase. Profils modèle, effort et style. Catalogue sans préférence de fournisseur. `taste.md` concret. | Moyenne à élevée (réécriture sans perdre une garantie) | Moyenne : relire le ton des skills et le gabarit de `taste.md` |
| 3. Hôte Claude Code | `riff init --host claude-code` installe skills, pointeur `CLAUDE.md`, hooks et sous-agents avec leur modèle. `doctor` vérifie le tout. | Moyenne | Moyenne : approuver les hooks une fois |
| 4. Pont de review | Astra via `codex exec` produit des reçus acceptés par les trois commandes de review. Un candidat volontairement buggé est bloqué. Une indisponibilité suit le fallback, visiblement. | Moyenne à élevée | Moyenne : juger si les reviews d'Astra sont utiles ou du bruit |
| 5. Pilote Claude et Astra | Un projet jetable fait `start`, `wave`, `finish`, rapport HTML et dashboard compris, avec au moins une wave qui traverse deux compactions à 400K. Puis un vrai projet personnel migre et fait une évolution. | Moyenne | Élevée : qualité du résultat et confort d'usage |
| 6. Preuve de réversibilité | La même petite phase passe avec Codex comme hôte et Opus comme reviewer (`claude -p`), seulement en changeant la config. | Faible à moyenne | Faible |
| 7. Bascule et documentation | Tes projets migrent un par un, à des frontières de phase. README, manuel HTML et installation décrivent la matrice testée. Dépôts GitHub renommés. | Faible | Moyenne : ordre de migration, projets clients en dernier |
| Plus tard | Hôtes Pi et Command Code, profils de modèles open source en style `guarded`. Chacun avec sa propre intégration et un pilote. | Moyenne chacun | Moyenne chacun |

En attendant, pour tes projets actuels : tu peux travailler sous Claude Code et lancer `/codex:adversarial-review` à la main avant les commits importants.

## Hors périmètre

- Génération d'images via Codex, computer use et logins délégués, implémentation partagée entre deux modèles : à reconsidérer après le pilote.
- Session d'orchestration qui pilote d'autres sessions (type Herdr) : intéressant, mais séparé de RIFF.
- Passerelle de modèles, runtime d'agents maison, import de l'état de l'ancien RIFF Claude.

## Questions encore ouvertes

1. **Noms des dossiers projet** : à proposer en phase 0, après vérification des chemins exacts de l'ancien RIFF Claude.
2. **Le projet personnel exact** pour le pilote réel : à choisir parmi ceux sans phase active.

La prochaine action, si tu valides, est la phase 0.
