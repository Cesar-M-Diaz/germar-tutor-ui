import { ModelSelector } from './ModelSelector';
import { useSession } from './SessionContext';

export function StudyHeaderControls() {
  const { drawerOpen, toggleDrawer, activeProvider, activeModel, setProviderModel } = useSession();

  return (
    <div className="flex items-start gap-2">
      <ModelSelector
        activeProvider={activeProvider}
        activeModel={activeModel}
        onSelect={setProviderModel}
      />
      <button
        data-testid="assistant-toggle"
        onClick={toggleDrawer}
        className={`shrink-0 rounded-md px-3 py-2 text-sm font-medium transition-colors ${
          drawerOpen
            ? 'bg-indigo-600 text-white'
            : 'bg-zinc-800 text-zinc-200 hover:bg-zinc-700 light:bg-zinc-100 light:text-zinc-800 light:hover:bg-zinc-200'
        }`}
      >
        {drawerOpen ? 'Cerrar asistente' : 'Asistente'}
      </button>
    </div>
  );
}
