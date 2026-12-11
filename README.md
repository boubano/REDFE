# e-CHL / e-EHL — SAF Hélicoptères

Application de saisie des contrôles et entraînements hors ligne PNT (annexes D.5.2) : l’instructeur ou l’examinateur saisit sur tablette, même sans réseau ; l’instructeur puis le pilote signent ; la fiche est verrouillée, son PDF est archivé avec son empreinte et envoyé au RDFE, qui valide ou renvoie avec motif.

Ce dépôt réalise le **lot 1** du cahier des charges (socle), plus F03 (comparaison d’éditions), F15 (tableau de bord) et F16 (export CSV). Les grilles D.5.2.12 éd. 2.2, D.5.2.13 éd. 2.3, D.5.2.14 éd. 2.2 et le scénario EHL AW109 Trekker A3 / 2027 sont repris de la maquette (`seed/`).

## Démarrage rapide (poste de développement)

Node.js 22.13 ou plus récent, aucune base externe.

```bash
npm install
```

```bash
AUTH_MODE=dev node server/seed.js --demo
```

```bash
npm run dev
```

Ouvrir http://localhost:8080 et choisir un compte fictif (TRI, TRE, pilotes, RDFE, RSC, administrateur). Sans `SMTP_HOST`, les mails sont écrits dans `data/outbox/*.eml`.

Tests :

```bash
npm test
```

```bash
node test/e2e.mjs http://localhost:8080
```

`npm test` couvre les règles métier (dont 12 cas ORO.FC.230) et la recette du lot 1 au niveau de l’API. `test/e2e.mjs` déroule le parcours complet dans Chromium : séance saisie, rechargée et signée **hors connexion**, synchronisation, PDF, mail RDFE, renvoi, avenant, validation, vérification d’empreinte, journal.

## Architecture

| Partie | Contenu |
|---|---|
| `shared/domain.js` | Règles métier communes à la tablette et au serveur : année du cycle, colonne de grille, items M, verdict et seuil de partial pass, contrôles avant clôture, échéance ORO.FC.230, empreinte du contenu signé, lecture des grilles texte, comparaison d’éditions. |
| `server/` | Node.js sans framework. SQLite (`node:sqlite`), PDF (pdfkit), mail (nodemailer), SSO Microsoft 365 (OpenID Connect, jose). |
| `web/` | PWA sans étape de build (un seul code pour iPad, Android et PC) : service worker, IndexedDB chiffré (AES-GCM 256, clé non exportable propre à l’appareil), file de synchronisation. |
| `seed/` | Grilles au format texte structuré et scénario JSON. `tools/extract_maquette.py` les a extraits de la maquette. |

### Hors connexion (F07, T02, T09)

Chaque saisie est écrite immédiatement dans IndexedDB chiffré, puis une opération est ajoutée à une file rejouée dans l’ordre au retour du réseau (création / saisie, signatures, avenant). Une séance n’a qu’un instructeur : la révision la plus récente de sa tablette fait foi, il n’y a pas de conflit possible. La signature est possible hors connexion : la tablette calcule l’empreinte du contenu, le serveur la recalcule à la réception et refuse toute divergence. Les éditions et scénarios en vigueur sont gardés sur la tablette. Mesure en test : séance de 72 items rouverte hors connexion en moins de 200 ms.

### Intégrité et traçabilité (F10, T05, T06)

- Fiche verrouillée dès la signature de l’instructeur : refus côté API **et** par des triggers SQLite (résultats, temps, contenu de la séance).
- Correction après renvoi uniquement par avenant : la fiche initiale reste intacte, l’avenant (texte + corrections par item) est signé, une nouvelle version du PDF est archivée.
- Empreinte SHA-256 du contenu signé (dans le PDF) et du PDF archivé (en base, dans le mail). `GET /api/sessions/:id/verify` recalcule l’empreinte ; le tableau de bord permet de vérifier un PDF reçu par mail.
- Journal d’audit chaîné (chaque entrée contient l’empreinte de la précédente), protégé contre la modification et la suppression par triggers ; intégrité vérifiée à chaque consultation.
- Signatures, avenants, validations et documents non modifiables ; suppression seulement par la purge de conservation tracée.

### Rôles

| Rôle | Droits |
|---|---|
| instructeur (TRI, TRE, contrôleur CEL) | crée et saisit ses séances, signe en premier ; habilitation vérifiée (TRE pour un CHL, TRI ou TRE pour un EHL, CEL ou TRE pour un CEL, type d’hélicoptère, date de validité) |
| pilote | lit ses seules fiches ; signe sur la tablette de l’instructeur, ou à distance si le paramètre le permet |
| rdfe | toutes les fiches, validation / renvoi motivé, cycle de vie des éditions et scénarios, import, paramètres |
| rsc | lecture, tableau de bord, export, journal |
| admin | comptes, rôles, habilitations, import, paramètres, journal |

## Correspondance avec le cahier des charges

| Exigence | Réalisation |
|---|---|
| F01 | Bibliothèque en données structurées ; import des grilles texte (`@annexe`, `@colonnes`, une ligne par item) et des scénarios JSON avec contrôle (colonnes, marques, doublons, items rattachés). |
| F02 | brouillon → revue → approuvée (référence d’approbation et date obligatoires) → en vigueur ; l’ancienne passe en archivée ; index unique « une édition en vigueur par annexe » ; édition figée dès sa soumission. |
| F03 | Comparaison de deux éditions (ajouts, suppressions, modifications de libellé, marques, mode). |
| F04 | Séance : pilote, annexe en vigueur seule, type (CHL 1 / CHL 2 / Complément / EHL / CEL), variante, support, date ; année du cycle, colonne et scénario déduits. |
| F05 | Six contrôles d’ouverture, obligatoires avant signature. |
| F06 | + / − en T1 et T2 (T2 seulement après un −), mode (vol, simulé, sol, NC ; mode imposé par la grille), observation, filtre « items M ». |
| F07 | Enregistrement local à chaque saisie, reprise d’une séance interrompue, synchronisation. |
| F08 | Scénario à côté de la grille ; cocher un événement met + sur ses items vides ; puces vers la ligne. |
| F09 | Items M sans résultat ni motif, temps de vol / nuit / NVIS / IFR, verdict proposé, résultat retenu avec justification, échéance. |
| F10 | Signatures manuscrites horodatées (instructeur puis pilote), appareil enregistré, verrouillage, avenant. |
| F11 | PDF au format de l’annexe : en-tête SAF, édition, toutes les rubriques et colonnes, signatures, bilan, pages numérotées ; page d’avenant. |
| F12 | File d’envoi persistante (réessais, jamais de double envoi) ; PDF au RDFE, copie instructeur et pilote ; accusé de lecture à l’ouverture par le RDFE. |
| F13 | Valider en un clic ou renvoyer avec motif obligatoire. |
| F15 | Statuts, partial pass, items M non réalisés, échéances à 90 jours, couverture des items sur le cycle par pilote, délai de réception. |
| F16 | Export CSV (séparateur ;, UTF-8 avec BOM pour Excel). |
| F17 | Formulaire vierge de l’édition en vigueur : PDF serveur, et impression depuis la tablette même sans réseau (Bibliothèque › Voir › Imprimer). |
| T01 | PWA installable, un seul code. |
| T02 | IndexedDB chiffré AES-GCM, synchronisation sans perte. |
| T03 | SSO Microsoft 365 (OpenID Connect + PKCE) ; double facteur exigé pour RDFE et administrateur (voir ci-dessous). |
| T04 | `npm run backup` (copie cohérente + archives PDF), `npm run restore-test` (restauration dans un dossier temporaire, contrôle d’intégrité SQLite, du journal et des empreintes PDF, résultat tracé au journal). |
| T05, T06 | Voir « Intégrité et traçabilité ». |
| T07 | Durée paramétrable (5 ans par défaut) ; purge quotidienne des fiches validées échues, tracée au journal. |
| T08 | Envoi par le serveur SMTP SAF ; destinataires limités aux comptes actifs et à l’adresse RDFE paramétrée. |
| T10 | Code et documentation dans ce dépôt. |

Non réalisé dans ce lot : **F14** (dépôt Air Maestro, en attente de la réponse de VELLOX ; l’export CSV sert d’export manuel), séparation des données XTA (point ouvert).

## Mise en production

1. Inscrire l’application dans Entra ID (application web, URI de redirection `https://<hôte>/auth/callback`), créer un secret.
2. Imposer le double facteur aux profils RDFE et administrateur par une stratégie d’accès conditionnel. Les jetons d’identité Entra n’exposent pas toujours la revendication `amr` : vérifier qu’elle contient `mfa` pour ces comptes, sinon passer `OIDC_REQUIRE_MFA_CLAIM=false` et s’appuyer sur l’accès conditionnel seul.
3. Configurer les variables (`.env.example`) : SMTP SAF, `PUBLIC_URL` en HTTPS (obligatoire pour le service worker et le cookie sécurisé), `DATA_DIR` sur un volume sauvegardé.
4. Créer le premier administrateur, puis les comptes et habilitations dans l’écran Administration :

```bash
node server/seed.js --admin prenom.nom@saf-helicopteres.fr "Prénom Nom"
```

5. Importer les grilles et scénarios (Bibliothèque › Importer), puis les faire passer par le circuit : soumission, approbation avec la référence de l’amendement Manex D, mise en vigueur.
6. Planifier `npm run backup` chaque jour et `npm run restore-test` chaque trimestre.
7. Placer le service derrière un reverse proxy HTTPS (hébergement UE).

## Règles à faire valider par le RDFE avant paramétrage

- **ORO.FC.230** : validité jusqu’à la fin du 6e mois suivant le mois du contrôle ; si le contrôle a lieu dans les 3 derniers mois civils de validité (du 1er jour du 3e mois avant l’échéance jusqu’à l’échéance), la nouvelle validité court depuis l’ancienne échéance. L’échéance n’est calculée que pour un contrôle réussi. Les 12 cas de `test/domain.test.js` sont à relire.
- **Partial pass** : 1 à N items en échec non repris en T2 → partial pass (EHL : ré-entraînement) ; plus de N → échec (EHL : vol complémentaire). N = 5 par défaut, paramétrable globalement ou par édition (`@seuil_partial_pass`).
- **Année du cycle** : A1 = 2025 par défaut (paramètre). Pour une grille sans colonne d’année (cycle P / I de l’AS350), l’instructeur choisit la colonne.
- **Temps de nuit** exigé si le scénario comporte des événements de nuit ou en variante NVIS ; temps NVIS / IFR exigés selon la variante.
- **Signature du pilote à distance** : désactivée par défaut (paramètre en heures, 48 pour l’ouvrir).

Points ouverts du cahier des charges toujours à arbitrer : API Air Maestro, signature simple ou avancée, durée de conservation (paramètre), seuil de partial pass, cycle P / I de l’AS350, hébergement, usage par XTA.

## Format d’import d’une grille

```
@annexe D.5.2.13
@titre Contrôle Hors Ligne H145 D3
@nature CHL
@helico H145 D3
@edition 2.3
@date 2026-12-01
@colonnes 1s=A1:Sim | 1h=A1:Hel | 2s=A2:Sim | 2h=A2:Hel | 3s=A3:Sim | 3h=A3:Hel | N=NVIS
@decisions T1 + | T1 - | T2 + | T2 -
@modifications Texte du tableau des modifications (répétable)
@seuil_partial_pass 5
§ 1. Briefing | note de rubrique
§§ Sous-rubrique | note
1.1 | Contrôle de la documentation machine | 1h=M 2h=M 3h=M N=M | observation type | mode imposé (vol, simulé, sol, NC)
```

Marques admises : M, M*, X, P, I, NA. Les items sans numéro sur la grille papier ont reçu un numéro technique (ex. `11.a`) à l’extraction ; à remplacer par la numérotation officielle lors de la prochaine édition.

## Exemples

`docs/captures/` : écrans de la recette automatique (données fictives). `docs/exemple-fiche-S-2027-001_v2.pdf` : fiche EHL signée avec son avenant ; `docs/exemple-formulaire-vierge-D.5.2.13.pdf` : formulaire papier du plan de reprise.
