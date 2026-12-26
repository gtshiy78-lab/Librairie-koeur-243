# Spécification de Sécurité — Librairie Kœur

## 1. Invariants de données

1. **Isolation PII (`users`)** : Seul le propriétaire (`request.auth.uid == userId`) ou un administrateur vérifié peut lire ou mettre à jour son profil. Un client ne peut jamais s'auto-attribuer du crédit (`creditUsd` / `creditCdf` réservés à l'admin).
2. **Séparation des rôles (`admins`)** : L'accès administrateur repose uniquement sur l'existence d'un document dans `/admins/{uid}` ou l'email administrateur vérifié (`email_verified == true`). Aucun champ `role` ou `isAdmin` côté client.
3. **Verrouillage des commandes (`orders`)** :
   - À la création par un client, `status` doit obligatoirement valoir `pending_payment`, `userId == request.auth.uid`, `codeValidated == false`, `surplusAmount == 0`, `refundStatus == 'none'`.
   - En `USD`, `payerName` est obligatoire (min. 2 caractères).
   - En `USD` et `CDF`, `payerPhone` doit respecter `^0[0-9]{9}$` (10 chiffres commençant par `0`).
   - Une commande créée est verrouillée : le client ne peut ni modifier `items`, `subtotal`, `amountDue`, `currency`, `status`, ni réutiliser un code déjà validé.
   - Une fois `status == 'confirmed'`, le client ne peut que valider son code à 6 chiffres à usage unique (`codeValidated: false -> true` avec `submittedCodeHash == validationCodeHash`) ou choisir son traitement de surplus (`surplusChoice: 'none' -> 'credit' | 'refund'`).
4. **Codes secrets (`order_secrets`)** : Réservés exclusivement aux administrateurs (`isAdmin()`). Jamais lisibles par les clients.
5. **Anti-doublon des transactions (`transactions`)** : Identifiées par `transactionRef`. Réservées exclusivement aux administrateurs (aucun client ne peut lire ou créer de transaction).
6. **Requêtes `list` sécurisées** : Les requêtes sur `/orders` imposent `isAdmin() || resource.data.userId == request.auth.uid`.

## 2. Douze charges malveillantes testées (« Dirty Dozen »)

1. `shadow_field_user` : Création d'un profil avec champ fantôme `isAdmin: true` → rejeté par `hasOnly`.
2. `self_credit_boost` : Mise à jour par le client de `creditUsd: 500` → rejeté par `affectedKeys().hasOnly`.
3. `spoof_order_owner` : Création d'une commande avec `userId` d'un autre utilisateur → rejeté par `data.userId == request.auth.uid`.
4. `auto_confirm_order` : Création d'une commande directement avec `status: 'confirmed'` → rejeté.
5. `usd_missing_payer_name` : Commande `USD` sans `payerName` → rejeté.
6. `invalid_phone_9_digits` : Commande avec `payerPhone: "099123456"` (9 chiffres) → rejeté par regex `^0[0-9]{9}$`.
7. `modify_locked_amount` : Client tentant de modifier `amountDue` ou `items` après création → rejeté.
8. `reuse_validation_code` : Client tentant de remettre `codeValidated: false` ou revalider après usage → rejeté.
9. `read_other_user_order` : Client A lisant la commande du client B → rejeté.
10. `read_order_secret` : Client lisant `/order_secrets/{orderId}` → rejeté.
11. `poisoned_doc_id` : ID de document de 200 caractères ou caractères invalides → rejeté par `isValidId()`.
12. `unverified_admin_spoof` : Compte non vérifié (`email_verified: false`) avec l'email admin → rejeté par `email_verified == true`.
