# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: tests/e2e-drawer-scroll.spec.js >> drawer has independent scroll and input visible
- Location: tests/e2e-drawer-scroll.spec.js:3:1

# Error details

```
Test timeout of 30000ms exceeded.
```

```
Error: page.waitForSelector: Test timeout of 30000ms exceeded.
Call log:
  - waiting for locator('input[placeholder="Pregunta algo sobre el texto..."]') to be visible

```

# Page snapshot

```yaml
- generic [ref=e1]:
  - main [ref=e2]:
    - generic [ref=e4]:
      - generic [ref=e6]:
        - link "German Learning Feed" [ref=e7] [cursor=pointer]:
          - /url: /
        - generic [ref=e8]:
          - generic [ref=e9]:
            - button "glm-5.1" [ref=e11]
            - button "Asistente" [active] [ref=e12]
          - button "Toggle theme" [ref=e13]: Oscuro
      - main [ref=e14]:
        - link "Volver al inicio" [ref=e16] [cursor=pointer]:
          - /url: /
        - generic [ref=e17]:
          - generic [ref=e18]: 2026-06-15 · ai
          - heading "El Bundestag aprueba la ley de ejecución del AI Act mientras EE.UU. y Europa compiten por liderar la IA" [level=1] [ref=e19]
        - generic [ref=e22]:
          - generic [ref=e23]:
            - button "Bilingue" [ref=e24]
            - button "Solo aleman" [ref=e25]
            - button "Solo espanol" [ref=e26]
          - generic [ref=e27]:
            - article [ref=e28]:
              - heading "Aleman" [level=3] [ref=e29]
              - generic [ref=e30]:
                - heading "Der Bundestag verabschiedet das KI-Durchführungsgesetz, während die USA und Europa um die KI-Führung kämpfen" [level=1] [ref=e31]
                - 'heading "Untertitel: Anthropic, Apple und Google stellen neue Modelle vor – in einer entscheidenden Woche für Regulierung und Industrie" [level=2] [ref=e32]'
                - paragraph [ref=e33]: "Die Woche vom 8. bis 14. Juni 2026 war eine der intensivsten des Jahres in Sachen künstliche Intelligenz. Drei Fronten haben sich gleichzeitig bewegt: Der Bundestag stimmte über das Gesetz zur Durchführung der europäischen KI-Verordnung ab, das Weiße Haus unterzeichnete eine neue Executive Order zur Sicherheit von Frontier-Modellen, und die großen US-Labors präsentierten Produkte, die generative KI in den Alltag bringen. Zusammengenommen zeigen diese Entwicklungen eine neue Landkarte: KI ist nicht mehr nur eine technologische Frage, sondern das Zentrum des geopolitischen und regulatorischen Wettbewerbs zwischen Washington, Brüssel und Berlin."
                - heading "Deutschland verabschiedet das nationale KI-Gesetz" [level=3] [ref=e34]
                - paragraph [ref=e35]: Am Donnerstag, dem 11. Juni 2026, hat der Bundestag den Gesetzentwurf zur Durchführung der europäischen KI-Verordnung (Verordnung EU 2024/1689) debattiert und verabschiedet. Der Text, bekannt als "KI-Marktüberwachungs-und-Innovationsförderungs-Gesetz" (21/4594), befindet sich seit dem 20. März im Verfahren und wurde an den Digitalausschuss überwiesen. Das Herzstück des neuen Rahmens ist die Bundesnetzagentur (BNetzA), die zur zentralen Marktüberwachungsbehörde für KI wird. Daneben soll eine unabhängige KI-Marktüberwachungskammer für Hochrisikosysteme sowie mindestens ein KI-Reallabor (regulatorische Sandbox) für KMUs und Start-ups entstehen.
                - paragraph [ref=e36]: "Die Geldbußen bei Verstößen gegen Mitwirkungs- und Auskunftspflichten können bis zu 50.000 Euro betragen. Der einmalige Erfüllungsaufwand für den Bund wird auf rund vier Millionen Euro geschätzt; der jährliche Aufwand liegt bei 15,9 Millionen Euro für den Bund und 33,1 Millionen Euro für die Länder. Der Präsident der BNetzA, Klaus Müller, begrüßte die zentrale Rolle seiner Behörde, warnte jedoch vor dem Risiko der föderalen Fragmentierung. SPD, Grüne und Die Linke forderten mehr Personal, Transparenz über Trainingsdaten und klare Regeln, um einen \"Flickenteppich\" zu vermeiden. Marvin Schulz (CDU) fasste die Haltung der Regierung in einem Satz zusammen: \"KI berge nur eine große Gefahr: nämlich sie anderen zu überlassen.\""
                - 'heading "USA: Executive Order zur Sicherung der Frontier-Modelle" [level=3] [ref=e37]'
                - paragraph [ref=e38]: "Fast zeitgleich, am 2. Juni 2026, unterzeichnete das Weiße Haus die Executive Order \"Promoting Advanced Artificial Intelligence Innovation and Security\". Der Text geht von einer zentralen Idee aus: Die US-Führungsrolle bei KI beruht auf Innovation der Industrie, nicht auf übermäßiger Regulierung. Zu den konkreten Maßnahmen gehört, dass die CISA Binding Operational Directives zur Stärkung der zivilen Bundessysteme herausgeben und das Finanzministerium gemeinsam mit der Industrie eine freiwillige AI Cybersecurity Clearinghouse aufbauen wird. Abschnitt 3 sieht einen geheimen Benchmarking-Prozess vor, um \"covered frontier models\" zu identifizieren; Entwickler können der US-Regierung bis zu 30 Tage vor der Veröffentlichung Zugang zu \"vertrauenswürdigen Partnern\" gewähren, wobei die Order ausdrücklich klarstellt, dass keine verbindliche Lizenz oder Vorabgenehmigung geschaffen wird."
                - 'heading "Markteinführungen der Woche: Anthropic, Apple und Google" [level=3] [ref=e39]'
                - paragraph [ref=e40]: "Auf der industriellen Seite brachte die Woche wichtige Ankündigungen. Anthropic stellte Fable 5 vor, das als leistungsfähigstes öffentliches Modell des Unternehmens beschrieben wird und über Schutzmechanismen verfügt, die hochriskante Anfragen automatisch umleiten. Apple präsentierte einen vollständig neu gestalteten Siri: konversationsfähiger, mit Verständnis für Bildschirminhalte und mit besserem Datenschutz durch On-Device-Verarbeitung. Google brachte DiffusionGemma auf den Markt, ein offenes Text-Diffusionsmodell — eine andere Technik als die Autoregression —, das bei strukturierten Aufgaben und Code schneller sein kann, und erweiterte Gemini 3.5 Live Translate, das nun in Echtzeit mehr als 70 Sprachen übersetzt und dabei die Stimmcharakteristika beibehält."
                - paragraph [ref=e41]: "Auch das Geld bewegt sich: Visa ermöglichte direkte Käufe in ChatGPT über sein Zahlungsnetzwerk, Mastercard startete Agent Pay für Transaktionen zwischen KI-Agenten, und Amazon erlaubt es Nutzern, personalisierte Produkte per Alexa-Anweisung zu entwerfen. In der Werbung ging OpenAI seine erste Drittanbieter-Messpartnerschaft mit LiveRamp ein und erweiterte die personalisierten ChatGPT-Anzeigen auf das Vereinigte Königreich."
                - heading "GITEX AI Europe kommt nach Berlin" [level=3] [ref=e42]
                - paragraph [ref=e43]: Vom 30. Juni bis 1. Juli 2026 öffnet die Messe Berlin ihre Tore für die GITEX AI Europe, mit 950 ausstellenden Unternehmen, mehr als 600 Investoren, 150 Rednern aus über 80 Ländern und 70 Stunden Programm. Der europäische Technologiemarkt wird laut Forrester im Jahr 2026 die Marke von 1,5 Billionen Euro überschreiten. Berlin steuert 57 Einhörner, ein Ökosystem im Wert von 169 Milliarden Euro und mehr als 9.000 KI-Fachkräfte bei — der viertgrößte KI-Talentpool Europas. Bundesdigitalminister Dr. Karsten Wildberger spricht über eine souveräne europäische Dateninfrastruktur. Zu den bestätigten Rednern gehören Ryan Foutty (Perplexity AI), der den Übergang von der "Antwortmaschine" zur "Aktionsmaschine" beschreibt, sowie Niklas Östberg (Delivery Hero).
                - heading "Warum das wichtig ist" [level=3] [ref=e44]
                - paragraph [ref=e45]: "Diese Woche zeigt, dass KI die experimentelle Phase verlassen hat und in eine institutionelle Phase eingetreten ist. Regulierung wird nicht mehr abstrakt diskutiert: Die KI-Verordnung wird angewendet, das Weiße Haus unterzeichnet Executive Orders, und die großen Anbieter schließen Zahlungs- und Werbeallianzen. Für die europäischen Verbraucher ist die sichtbarste Wirkung der neue Siri, KI-gestützte Zahlungen und mehr algorithmische Transparenz; für Unternehmen die Schaffung regulatorischer Sandboxes in Deutschland; und für die Geopolitik ein immer offenerer Wettbewerb zwischen dem regulierten europäischen Modell und dem innovationsliberalen US-Modell."
            - article [ref=e46]:
              - heading "Espanol" [level=3] [ref=e47]
              - generic [ref=e48]:
                - heading "El Bundestag aprueba la ley de ejecución del AI Act mientras EE.UU. y Europa compiten por liderar la IA" [level=1] [ref=e49]
                - 'heading "Subtitulo: Anthropic, Apple y Google lanzan nuevos modelos en una semana clave para la regulación y la industria" [level=2] [ref=e50]'
                - paragraph [ref=e51]: "La semana del 8 al 14 de junio de 2026 ha sido una de las más intensas del año en materia de inteligencia artificial. Tres frentes se han movido a la vez: el Bundestag alemán votó la ley que aplicará el Reglamento europeo de IA, la Casa Blanca firmó una nueva orden ejecutiva sobre seguridad de modelos frontera y los grandes laboratorios de EE.UU. presentaron productos que acercan la IA generativa a la vida cotidiana. En conjunto, estos movimientos dibujan un mapa nuevo: la IA ya no es solo una cuestión tecnológica, sino el centro de la competencia geopolítica y regulatoria entre Washington, Bruselas y Berlín."
                - heading "Alemania vota la ley nacional del AI Act" [level=3] [ref=e52]
                - paragraph [ref=e53]: El jueves 11 de junio de 2026, el Bundestag debatió y votó el proyecto de ley para aplicar en Alemania el Reglamento europeo de Inteligencia Artificial (Regulación UE 2024/1689). El texto, conocido como "KI-Marktüberwachungs-und-Innovationsförderungs-Gesetz" (21/4594), lleva en trámite desde el 20 de marzo y fue derivado al Comité Digital. La pieza central del nuevo marco es la Bundesnetzagentur (BNetzA), que se convierte en la autoridad principal de supervisión del mercado de IA. Junto a ella se creará una Cámara Independiente de Supervisión para los sistemas de alto riesgo y al menos un KI-Reallabor (sandbox regulatorio) enfocado en PYMEs y startups.
                - paragraph [ref=e54]: "Las sanciones por incumplimiento de los deberes de cooperación e información pueden llegar hasta 50.000 euros. El coste único de implementación para el Bundestag se estima en cuatro millones de euros, mientras que el coste anual ronda los 15,9 millones para el Gobierno federal y 33,1 millones para los Länder. El presidente de la BNetzA, Klaus Müller, celebró el papel central de su organismo, pero advirtió del riesgo de fragmentación federal. La SPD, los Verdes y Die Linke pidieron más personal, transparencia sobre los datos de entrenamiento y reglas claras para evitar un \"Flickenteppich\" (mosaico irregular) de normas. Marvin Schulz, diputado de la CDU, resumió la postura del Gobierno con una frase: \"KI berge nur eine große Gefahr: nämlich sie anderen zu überlassen\" (el único gran peligro de la IA es dejársela a otros)."
                - 'heading "EE.UU.: orden ejecutiva para asegurar los modelos frontera" [level=3] [ref=e55]'
                - paragraph [ref=e56]: "Casi al mismo tiempo, el 2 de junio de 2026, la Casa Blanca firmó la orden ejecutiva \"Promoting Advanced Artificial Intelligence Innovation and Security\". El texto parte de una idea central: el liderazgo estadounidense en IA se basa en la innovación de la industria, no en una regulación excesiva. Entre las medidas concretas, la CISA (Agencia de Ciberseguridad y Seguridad de Infraestructuras) deberá emitir Binding Operational Directives para reforzar los sistemas federales civiles, y el Tesoro creará un AI Cybersecurity Clearinghouse voluntario con la industria. La sección 3 establece un proceso clasificado de benchmarking para identificar los \"covered frontier models\"; los desarrolladores podrán dar acceso al Gobierno de EE.UU. hasta 30 días antes del lanzamiento a \"socios de confianza\", aunque la orden aclara explícitamente que no se crea ninguna licencia obligatoria ni mecanismo de preaprobación."
                - 'heading "Lanzamientos de la semana: Anthropic, Apple y Google" [level=3] [ref=e57]'
                - paragraph [ref=e58]: "En el plano industrial, la semana trajo anuncios importantes. Anthropic presentó Fable 5, descrito como su modelo más capaz para el público general, con salvaguardas que redirigen automáticamente las solicitudes de alto riesgo. Apple, por su parte, presentó un Siri completamente reconstruido: más conversacional, capaz de entender el contenido en pantalla y con mejoras de privacidad mediante procesamiento en el dispositivo. Google lanzó DiffusionGemma, un modelo abierto de difusión de texto —una técnica distinta a la autorregresión— que puede ser más rápido para tareas estructuradas y de código, y amplió Gemini 3.5 Live Translate, que ahora traduce en tiempo real más de 70 idiomas conservando las características de la voz original."
                - paragraph [ref=e59]: "El dinero también se mueve: Visa habilitó compras directas dentro de ChatGPT mediante su red de pagos, Mastercard lanzó Agent Pay para transacciones entre agentes de IA, y Amazon permite a los usuarios diseñar mercancía personalizada mediante instrucciones a Alexa. En publicidad, OpenAI firmó su primera alianza de medición de terceros con LiveRamp y extendió los anuncios personalizados de ChatGPT al Reino Unido."
                - heading "GITEX AI Europe llega a Berlín" [level=3] [ref=e60]
                - paragraph [ref=e61]: Del 30 de junio al 1 de julio de 2026, la Messe Berlin acogerá la GITEX AI Europe, con 950 empresas expositoras, más de 600 inversores, 150 ponentes de más de 80 países y 70 horas de contenido. El mercado tecnológico europeo, según Forrester, superará los 1,5 billones de euros en 2026. Berlín aporta 57 unicornios, un ecosistema valorado en 169 mil millones de euros y más de 9.000 profesionales de IA, lo que la sitúa como el cuarto mayor polo de talento en IA de Europa. El Ministro Federal Digital, Dr. Karsten Wildberger, intervendrá sobre infraestructura soberana de datos. Entre los ponentes confirmados están Ryan Foutty (Perplexity AI), que defiende la transición de la "máquina de respuestas" a la "máquina de acciones", y Niklas Östberg (Delivery Hero).
                - heading "Por qué importa" [level=3] [ref=e62]
                - paragraph [ref=e63]: "Esta semana muestra que la IA ha pasado de la experimentación a la fase institucional. La regulación ya no se discute en abstracto: el AI Act se aplica, la Casa Blanca firma órdenes ejecutivas y los grandes operadores firman alianzas de pago y publicidad. Para los consumidores europeos, el efecto más visible será la llegada de Siri renovado, los pagos con IA y una mayor transparencia algorítmica; para las empresas, la creación de sandboxes regulatorios en Alemania; y para la geopolítica, una competencia cada vez más abierta entre el modelo regulado europeo y el modelo de innovación liberal de EE.UU."
        - group [ref=e64]:
          - generic "Ver research log" [ref=e65] [cursor=pointer]
      - generic [ref=e67]:
        - generic [ref=e68]:
          - generic [ref=e69]: Reproductor de audio
          - generic [ref=e70]: Parte 1 de 3
        - generic [ref=e71]:
          - button "Anterior" [disabled] [ref=e72]
          - button "Reproducir" [ref=e73]
          - button "Siguiente" [ref=e74]
          - slider [ref=e76]: "0"
          - generic [ref=e77]: 0:00 / 2:49
          - combobox [ref=e78]:
            - option "0.75x"
            - option "1x" [selected]
            - option "1.25x"
            - option "1.5x"
  - generic [ref=e81]:
    - button "Menu" [ref=e82]:
      - img [ref=e84]
      - generic: Menu
    - button "Inspect" [ref=e88]:
      - img [ref=e90]
      - generic: Inspect
    - button "Audit" [ref=e92]:
      - img [ref=e94]
      - generic: Audit
    - button "Settings" [ref=e97]:
      - img [ref=e99]
      - generic: Settings
```

# Test source

```ts
  1  | import { test, expect } from '@playwright/test';
  2  | 
  3  | test('drawer has independent scroll and input visible', async ({ page }) => {
  4  |   await page.goto('http://localhost:4321/session/2026-06-15/ai');
  5  |   await page.waitForSelector('button:has-text("Asistente")');
  6  |   await page.click('button:has-text("Asistente")');
> 7  |   await page.waitForSelector('input[placeholder="Pregunta algo sobre el texto..."]');
     |              ^ Error: page.waitForSelector: Test timeout of 30000ms exceeded.
  8  | 
  9  |   const form = page.locator('form:has(input[placeholder="Pregunta algo sobre el texto..."])');
  10 | 
  11 |   // Fill chat with several messages to force scroll
  12 |   for (let i = 0; i < 10; i++) {
  13 |     const input = form.locator('input');
  14 |     await input.fill(`mensaje ${i}`);
  15 |     await form.locator('button[type="submit"]').click();
  16 |     await page.waitForTimeout(300);
  17 |   }
  18 | 
  19 |   // Input should still be visible without scrolling
  20 |   const input = form.locator('input');
  21 |   await expect(input).toBeVisible();
  22 |   const box = await input.boundingBox();
  23 |   expect(box.y).toBeGreaterThan(700);
  24 | 
  25 |   await page.screenshot({ path: '/tmp/opencode/session-drawer-scroll.png' });
  26 | });
  27 | 
```