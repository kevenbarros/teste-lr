import { NavLink, Outlet, Route, Routes } from 'react-router-dom';
import Relogio from './pages/Relogio.jsx';
import Quarto from './pages/Quarto.jsx';
import Porao from './pages/Porao.jsx';
import Musica from './pages/Musica.jsx';
import Config from './pages/Config.jsx';
import Tempo from './pages/Tempo.jsx';
import FinalizarJogo from './components/FinalizarJogo.jsx';
import Momentos from './pages/Momentos.jsx';
import EquipeVideos from './pages/EquipeVideos.jsx';
import MomentoButton from './components/MomentoButton.jsx';
import { useEffect, useState } from 'react';
import { useChrono, chronoDisplayText } from './lib/localChrono.js';

const STATE_LABEL = {
  idle: 'Parado',
  preparing: 'Preparando',
  running: 'Rodando',
  paused: 'Pausado',
  finished: 'Finalizado',
};

// Clicar no relógio da nav abre o visor em outra aba — é o mesmo endereço que
// se abre nos outros computadores da rede.
function NavChrono() {
  const snap = useChrono();
  return (
    <a href="/tempo" target="_blank" rel="noreferrer"
      className={`nav-sixled ${snap.state}`}
      title={`${STATE_LABEL[snap.state]} — abrir visor do tempo`}>
      <span className="nav-sixled-dot" />
      <span className="nav-sixled-time">{chronoDisplayText(snap)}</span>
    </a>
  );
}

// Endereço do visor do tempo para os outros PCs da rede, sempre à vista.
// Reconsulta a cada 30s porque o IP desta máquina pode mudar (DHCP). Clicar
// copia o endereço.
function NavAddress() {
  const [urls, setUrls] = useState([]);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = () => fetch('/api/network')
      .then((r) => r.json())
      .then((d) => { if (alive) setUrls(d.urls || []); })
      .catch(() => {});
    load();
    const t = setInterval(load, 30000);
    return () => { alive = false; clearInterval(t); };
  }, []);

  if (!urls.length) return null;
  const main = urls[0];
  const copy = () => {
    navigator.clipboard?.writeText(main).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }).catch(() => {});
  };

  return (
    <button type="button" className="nav-address" onClick={copy}
      title={`Abra no outro PC da rede (clique para copiar)${urls.length > 1 ? ' · outros: ' + urls.slice(1).join(', ') : ''}`}>
      <span className="nav-address-label">{copied ? 'copiado!' : 'visor na rede'}</span>
      <span className="nav-address-url">{main.replace('http://', '')}</span>
    </button>
  );
}

const navClass = ({ isActive }) => `nav-link${isActive ? ' active' : ''}`;

function Shell() {
  return (
    <div className="shell">
      <nav className="shell-nav">
        <NavLink to="/relogio" className={navClass}>Relógio</NavLink>
        <NavLink to="/quarto" className={navClass}>Quarto</NavLink>
        <NavLink to="/porao" className={navClass}>Porão</NavLink>
        <NavLink to="/musica" className={navClass}>Música</NavLink>
        <NavLink to="/momentos" className={navClass}>Momentos</NavLink>
        <NavLink to="/config" className={navClass}>Configuração</NavLink>
        <NavAddress />
        <NavChrono />
        <MomentoButton />
        <FinalizarJogo />
      </nav>
      <main className="shell-main">
        <Outlet />
      </main>
    </div>
  );
}

export default function App() {
  return (
    <Routes>
      {/* O visor fica fora do shell: tela limpa, sem nav nem controles. */}
      <Route path="/tempo" element={<Tempo />} />
      {/* Vídeos para outro PC da rede: só os momentos, sem os controles da sala. */}
      <Route path="/videos" element={<Momentos standalone />} />
      {/* O que o QR code abre no celular do cliente: só a equipe, só leitura. */}
      <Route path="/videos/:id" element={<EquipeVideos />} />
      <Route element={<Shell />}>
        <Route path="/relogio" element={<Relogio />} />
        <Route path="/quarto" element={<Quarto />} />
        <Route path="/porao" element={<Porao />} />
        <Route path="/musica" element={<Musica />} />
        <Route path="/momentos" element={<Momentos />} />
        <Route path="/config" element={<Config />} />
        <Route path="*" element={<Relogio />} />
      </Route>
    </Routes>
  );
}
