import { ModelSelector } from './ModelSelector';
import { useSession } from './SessionContext';

export function StudyHeaderControls() {
  const { drawerOpen, toggleDrawer, activeProvider, activeModel, setProviderModel } = useSession();

  return (
    <div className="flex items-start gap-2">
      {/* En móvil, el selector de modelo vive en el drawer para no saturar el header. */}
      <div className="hidden sm:block">
        <ModelSelector
          activeProvider={activeProvider}
          activeModel={activeModel}
          onSelect={setProviderModel}
        />
      </div>
      <button
        data-testid="assistant-toggle"
        onClick={toggleDrawer}
        className={`shrink-0 rounded-md px-2.5 py-2 text-sm font-medium transition-colors sm:px-3 ${
          drawerOpen
            ? 'bg-indigo-600 text-white'
            : 'bg-zinc-800 text-zinc-200 hover:bg-zinc-700 light:bg-zinc-100 light:text-zinc-800 light:hover:bg-zinc-200'
        }`}
      >
        <span className="hidden sm:inline">{drawerOpen ? 'Cerrar asistente' : 'Asistente'}</span>
        <span className="sm:hidden">IA</span>
      </button>
    </div>
  );
}
