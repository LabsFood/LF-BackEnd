-- Déclaration CESU en ligne sans justificatif.
--
-- `ck_cesu_settlements_ecesu_proof` (20261014120000_booking_flow_fields) exigeait un
-- fichier pour chaque e-CESU. Depuis le parcours CRCESU, le justificatif est facultatif :
-- l'encaissement se confirme en rapprochant le virement reçu sur le compte de la SAS.
-- La contrainte était restée, et chaque déclaration sans fichier finissait en erreur 500.
--
-- Aucune donnée n'est modifiée. Un fichier envoyé reste contrôlé et conservé.
ALTER TABLE "cesu_settlements" DROP CONSTRAINT IF EXISTS "ck_cesu_settlements_ecesu_proof";
