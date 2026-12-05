# Buzz Party

Compteur de points pour quizz avec buzzers : saisie sur smartphone, affichage sur iPad / Mac.

> **Note pour celles et ceux qui souhaitent utiliser ce dépôt avec des buzzers**
>
> Cette application ne communique avec **aucun buzzer** (ni Bluetooth, ni radio, ni USB) : c'est un simple compteur de points.
> Elle est pensée pour être utilisée avec des buzzers autonomes de type **Retekess TM** (ou équivalents), qui signalent eux-mêmes qui a buzzé en premier, mais **sans y être connectée**.
> C'est donc l'animateur qui relève l'ordre indiqué par les buzzers et le saisit à la main sur son smartphone (voir ci-dessous).
> Tout buzzer indiquant l'ordre d'arrivée (ou même l'oreille et la main levée) convient de la même façon.

## Utilisation

1. Sur l'iPad ou le Mac : ouvrir la page → **Ouvrir l'affichage**. Un code à 4 caractères et un QR code apparaissent.
2. Sur le smartphone : scanner le QR code (ou ouvrir la page et saisir le code).
3. Sur le smartphone : choisir le nombre de joueurs, les noms, les couleurs → **Démarrer**.
4. À chaque manche : toucher les joueurs **dans l'ordre du buzzer** (1er, 2e, 3e, 4e) puis **Valider**.
   - `±` sur une tuile : ajouter / retirer des points à la main.
   - `↶` : annuler la dernière saisie. `☰` : barème, célébrations, historique, joueurs, fin de partie.

## Fonctionnement technique

- Aucun serveur applicatif : l'écran d'affichage garde l'état de la partie (sauvegardé dans le navigateur) et la télécommande lui envoie des actions en WebRTC (PeerJS, service de mise en relation public gratuit).
- Dans un même navigateur (2 onglets), la liaison passe aussi par `BroadcastChannel`.
- Pour l'utiliser en dehors de chez soi, l'héberger en HTTPS (Vercel, Netlify, GitHub Pages…) : le dossier est un site statique.
- Test local : `python3 -m http.server 5173` puis http://localhost:5173

## Fichiers

- `index.html`, `style.css`, `app.js` : l'application
- `vendor/` : PeerJS et générateur de QR code (copies locales)

## Licence

MIT — voir [LICENSE](LICENSE). Les bibliothèques de `vendor/` (PeerJS, qrcode-generator) sont également sous licence MIT.
