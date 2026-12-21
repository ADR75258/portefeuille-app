# Portefeuille

Android-app die je Bolero- en Saxo-portefeuille toont, rechtstreeks uit je eigen Google Sheet.

- Leest de tabbladen met transacties, stortingen (Total invested), dividenden en Old portfolio.
- Nieuwe transacties, stortingen en dividenden worden als nieuwe rij in de sheet gezet.
- Koersen en historische koersen komen van Yahoo Finance.
- Er staat geen enkele portefeuillegegeven in deze repository. De link naar je sheet, je pincode en je instellingen blijven op je telefoon.

## Installeren

Open op je telefoon **Releases → nieuwste versie → portefeuille.apk** en installeer die.

## Updates

Elke wijziging op `main` bouwt een nieuwe release.
- Schermen en berekeningen worden automatisch bijgewerkt bij het openen van de app.
- Verhoog `apkVersion` in `package.json` alleen bij wijzigingen aan de Android-app zelf; de app toont dan een knop om de nieuwe APK te installeren.
