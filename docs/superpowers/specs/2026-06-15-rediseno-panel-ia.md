# Spec: Rediseño del panel de IA en la sesión de lectura

**Fecha:** 2026-06-15  
**Rama:** `feat/highlighting-and-ai-tutor`  
**Autor:** opencode

## Contexto

El lector bilingüe actual incluye un drawer de IA (`StudyDrawer`) que se renderiza como overlay fijo a la derecha. Esto provoca dos problemas visuales:

1. El drawer cubre parte del texto y del reproductor de audio.
2. El selector de modelo (`ModelSelector`) está dentro del drawer y, al abrirse hacia arriba (`bottom-full`), queda parcialmente oculto detrás del borde superior del drawer.

## Objetivo

Mover el control del asistente al header global, transformar el drawer en un panel lateral que empuje el contenido, y corregir el despliegue del selector de modelo.

## Decisiones de diseño

### 1. Botón y selector en el header

- El botón "Abrir asistente de estudio" y el selector de modelo se moverán al header de `Layout.astro`.
- El selector mostrará el modelo activo (`provider:model`) y abrirá hacia abajo, con suficiente espacio disponible.
- Ambos controles serán un único React island (`StudyHeaderControls`) para compartir estado de provider/model/drawer.

### 2. Panel lateral en lugar de overlay

- `StudyDrawer` dejará de usar `fixed` + overlay semitransparente.
- Se convertirá en un panel lateral flexible (`flex-shrink-0`) dentro de un contenedor principal de la página de sesión.
- Cuando esté abierto, el lector y el reproductor se desplazarán hacia la izquierda y reducirán su ancho.
- Cuando esté cerrado, el lector ocupa todo el ancho disponible.

### 3. Contenedor de la sesión

- La página `[date]/[topic].astro` envolverá el lector y el drawer en un `div` con `display: flex`.
- El panel de investigación (`ResearchPanel`) y el reproductor de audio se mantendrán dentro de la columna principal.
- El audio sigue siendo fijo en la parte inferior, pero ahora no compite con el drawer.

## Componentes afectados

| Archivo | Cambio |
|---------|--------|
| `src/layouts/Layout.astro` | Incluirá `<StudyHeaderControls client:load />` antes del `ThemeToggle`. |
| `src/components/StudyHeaderControls.tsx` | Nuevo island: botón del asistente + `ModelSelector` compartiendo estado. |
| `src/components/StudySession.tsx` | Dejará de renderizar el botón manual y el selector; recibirá `drawerOpen` y callbacks vía props/contexto. |
| `src/components/StudyDrawer.tsx` | Dejará de ser `fixed`/overlay; usará `h-full`, `w-[420px]`, `border-l`. |
| `src/pages/session/[date]/[topic].astro` | Envolverá `StudySession` + `StudyDrawer` en layout flex. |
| `src/components/ModelSelector.tsx` | Ajustar posición del dropdown para abrir hacia abajo (`top-full mt-1`). |

## Comportamiento esperado

- Al cargar la página, el chat está cerrado y el lector ocupa todo el ancho.
- Al pulsar el botón del header, el chat se abre a la derecha y el contenido se encoge suavemente.
- Seleccionar texto y pulsar "Traducir"/"Gramática" abre automáticamente el chat y envía el mensaje.
- El selector de modelo se despliega completo hacia abajo desde el header, sin cortarse.
- El reproductor de audio permanece visible y accesible en todo momento.

## Notas técnicas

- `useState` en `[topic].astro` no es posible (Astro server), por lo que se creará un componente padre React (`SessionLayout`) que contenga `StudyHeaderControls`, `StudySession` y `StudyDrawer`.
- `SessionLayout` centraliza `drawerOpen`, `activeProvider` y `activeModel`, y los pasa como props a los hijos.
- Alternativa: usar `nanostores` o eventos personalizados. Se prefiere un componente padre React para mantener la simplicidad.

## Pendientes de validación

- [ ] Verificar que el selector no se corte en pantallas pequeñas.
- [ ] Confirmar que el reproductor de audio no queda detrás del panel lateral.
- [ ] Revisar transición suave del ancho del lector.

## Relacionado

- `AGENTS.md` — convenciones del proyecto.
- `handoff.md` — contexto previo del feature de highlighting + AI tutor.
