import { useState, useEffect, lazy, Suspense } from 'react'
import ProjectList from './components/ProjectList'
import AgentChatTab from './components/AgentChatTab'
import Dashboard from './components/Dashboard'
import StatusBar from './components/StatusBar'
import SettingsModal from './components/SettingsModal'
import LogsModal from './components/LogsModal'
import WelcomeModal from './components/WelcomeModal'
import Stardust from './components/Stardust'
import PluginsWindow from './components/PluginsWindow'
import { MessageSquare, LayoutDashboard, Puzzle, Settings, Terminal, GitBranch, Sparkles } from 'lucide-react'

// Code-split heavy components — THREE.js (~500KB) and Graph Studio load only when needed
const GraphStudio = lazy(() => import('./components/GraphStudio'))
const HolocronVrModal = lazy(() => import('./components/HolocronVrModal'))

import { api } from './api/api'

export default function App() {
  const [projects, setProjects] = useState([])
  const [selectedProject, setSelectedProject] = useState(null)
  const [isModalOpen, setIsModalOpen] = useState(false)
  const [isLogsOpen, setIsLogsOpen] = useState(false)
  const [activeTab, setActiveTab] = useState('chat') // 'chat', 'graph', 'dashboard', 'plugins', 'stardust'
  const [isRefreshingProjects, setIsRefreshingProjects] = useState(false)
  const [vrLaunch, setVrLaunch] = useState(null)

  useEffect(() => {
    fetchProjects()
    const openVr = event => setVrLaunch(event.detail)
    // Holocron's "Ask Agent": close the viewer and bring Chat forward; the
    // chat tab pre-fills the question itself (see AgentChatTab).
    const askAgent = () => { setVrLaunch(null); setActiveTab('chat') }
    window.addEventListener('yodaman:view-in-vr', openVr)
    window.addEventListener('yodaman:ask-agent', askAgent)
    return () => {
      window.removeEventListener('yodaman:view-in-vr', openVr)
      window.removeEventListener('yodaman:ask-agent', askAgent)
    }
  }, [])


  const fetchProjects = async () => {
    setIsRefreshingProjects(true)
    try {
      const data = await api.getProjects()
      const nextProjects = data.map(p => ({
        id: p.id,
        name: p.name,
        path: p.path,
        files: []
      }))
      setProjects(nextProjects)
      setSelectedProject(current => {
        if (!current) return null
        return nextProjects.find(p => p.path === current.path || p.id === current.id) || null
      })
    } catch (err) {
      console.error('Failed to fetch projects:', err)
    } finally {
      setIsRefreshingProjects(false)
    }
  }

  const handleReindex = async () => {
    if (!selectedProject) return
    try {
      const result = await api.reindex(selectedProject.path)
      await fetchProjects()
      window.alert(result.message || 'Indexing queued.')
    } catch (err) {
      console.error('Reindex failed:', err)
      window.alert(`Sync failed: ${err.message}`)
    }
  }

  const handleDeleteProject = async (path) => {
    try {
      await api.removeProject(path)
      setProjects(prev => prev.filter(p => p.path !== path))
      if (selectedProject?.path === path) {
        setSelectedProject(null)
      }
    } catch (err) {
      console.error('Delete project failed:', err)
      throw err
    }
  }

  const handleUpdateProjectPath = async (path, nextPath) => {
    try {
      const updated = await api.updateProjectPath(path, nextPath)
      await fetchProjects()
      if (selectedProject?.path === path) {
        setSelectedProject({
          id: updated.path,
          name: updated.path.split('/').filter(Boolean).pop() || updated.path,
          path: updated.path,
          files: []
        })
      }
    } catch (err) {
      console.error('Update project path failed:', err)
      throw err
    }
  }

  return (
    <div className="relative flex flex-col h-screen bg-[#020617] text-slate-100 overflow-hidden font-inter">
      {/* Background Glows */}
      <div className="absolute top-[-10%] left-[-10%] w-[40%] h-[40%] bg-indigo-600/5 rounded-full blur-[120px] pointer-events-none"></div>
      <div className="absolute bottom-[-10%] right-[-10%] w-[40%] h-[40%] bg-purple-600/5 rounded-full blur-[120px] pointer-events-none"></div>

      <StatusBar />
      
      <main className="flex flex-1 overflow-hidden relative z-10">
        <ProjectList
          projects={projects}
          selectedProject={selectedProject}
          onSelect={(id) => setSelectedProject(projects.find(p => p.id === id))}
          onReindex={handleReindex}
          onOpenSettings={() => setIsModalOpen(true)}
          onRefresh={fetchProjects}
          isRefreshing={isRefreshingProjects}
          onDelete={handleDeleteProject}
          onUpdatePath={handleUpdateProjectPath}
        />
        
        <div className="flex-1 min-w-0 flex flex-col relative">
          {/* Tab Navigation */}
          <div className="flex items-end justify-between gap-4 p-4 pb-0">
            <div className="flex gap-1 min-w-0 overflow-x-auto custom-scrollbar">
              <button 
                onClick={() => setActiveTab('chat')}
                className={`flex items-center gap-2 px-2.5 py-2 xl:px-6 rounded-t-2xl border-t border-x border-white/5 transition-all font-bold text-xs uppercase xl:tracking-widest [&>svg]:hidden xl:[&>svg]:block ${activeTab === 'chat' ? 'bg-white/[0.03] text-indigo-400 border-indigo-500/30' : 'text-slate-500 hover:text-slate-300 hover:bg-white/[0.01]'}`}
              >
                <MessageSquare size={14} />
                Chat
              </button>
              <button 
                onClick={() => setActiveTab('graph')}
                className={`flex items-center gap-2 px-2.5 py-2 xl:px-6 rounded-t-2xl border-t border-x border-white/5 transition-all font-bold text-xs uppercase xl:tracking-widest [&>svg]:hidden xl:[&>svg]:block ${activeTab === 'graph' ? 'bg-white/[0.03] text-cyan-300 border-cyan-500/30' : 'text-slate-500 hover:text-slate-300 hover:bg-white/[0.01]'}`}
              >
                <GitBranch size={14} />
                Graph
              </button>
              <button 
                onClick={() => setActiveTab('dashboard')}
                className={`flex items-center gap-2 px-2.5 py-2 xl:px-6 rounded-t-2xl border-t border-x border-white/5 transition-all font-bold text-xs uppercase xl:tracking-widest [&>svg]:hidden xl:[&>svg]:block ${activeTab === 'dashboard' ? 'bg-white/[0.03] text-indigo-400 border-indigo-500/30' : 'text-slate-500 hover:text-slate-300 hover:bg-white/[0.01]'}`}
              >
                <LayoutDashboard size={14} />
                Dashboard
              </button>
              <button 
                onClick={() => setActiveTab('plugins')}
                className={`flex items-center gap-2 px-2.5 py-2 xl:px-6 rounded-t-2xl border-t border-x border-white/5 transition-all font-bold text-xs uppercase xl:tracking-widest [&>svg]:hidden xl:[&>svg]:block ${activeTab === 'plugins' ? 'bg-white/[0.03] text-indigo-400 border-indigo-500/30' : 'text-slate-500 hover:text-slate-300 hover:bg-white/[0.01]'}`}
              >
                <Puzzle size={14} />
                Plugins
              </button>
              <button 
                onClick={() => setActiveTab('stardust')}
                className={`flex items-center gap-2 px-2.5 py-2 xl:px-6 rounded-t-2xl border-t border-x border-white/5 transition-all font-bold text-xs uppercase xl:tracking-widest [&>svg]:hidden xl:[&>svg]:block ${activeTab === 'stardust' ? 'bg-white/[0.03] text-amber-400 border-amber-500/30' : 'text-slate-500 hover:text-slate-300 hover:bg-white/[0.01]'}`}
              >
                <Sparkles size={14} />
                Stardust
              </button>
            </div>
            <div className="mb-2 flex shrink-0 items-center gap-2">
              <button
                onClick={() => setIsLogsOpen(true)}
                className="flex items-center gap-2 rounded-xl border border-cyan-500/20 bg-cyan-500/10 px-3 py-2 xl:px-4 text-xs font-bold uppercase xl:tracking-widest text-cyan-200 transition-all hover:border-cyan-400/50 hover:bg-cyan-500/20 hover:text-white"
                title="Open runtime logs"
              >
                <Terminal size={15} />
                Logs
              </button>
              <button
                onClick={() => setIsModalOpen(true)}
                className="flex items-center gap-2 rounded-xl border border-indigo-500/20 bg-indigo-500/10 px-3 py-2 xl:px-4 text-xs font-bold uppercase xl:tracking-widest text-indigo-300 transition-all hover:border-indigo-400/50 hover:bg-indigo-500/20 hover:text-white"
                title="Open configuration"
              >
                <Settings size={15} />
                Settings
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto bg-white/[0.01] border-t border-white/5 custom-scrollbar">
            <div style={{display: activeTab === 'chat' ? 'contents' : 'none'}}>
              <AgentChatTab selectedProject={selectedProject} />
            </div>
            <div style={{display: activeTab === 'graph' ? 'contents' : 'none'}}>
              <Suspense fallback={<div className="flex items-center justify-center h-48"><div className="animate-spin h-5 w-5 border-2 border-indigo-400 border-t-transparent rounded-full" /></div>}>
                {/* Keyed: a late answer for the last workspace must not land in this one. */}
                <GraphStudio key={selectedProject?.path} selectedProject={selectedProject} />
              </Suspense>
            </div>
            <div style={{display: activeTab === 'dashboard' ? 'contents' : 'none'}}>
              <Dashboard />
            </div>
            <div style={{display: activeTab === 'stardust' ? 'contents' : 'none'}}>
              <Stardust selectedProject={selectedProject} />
            </div>
            <div style={{display: activeTab === 'plugins' ? 'contents' : 'none'}}>
              <PluginsWindow selectedProject={selectedProject} />
            </div>
          </div>

        </div>
      </main>


      {isModalOpen && (
        <SettingsModal
          onClose={() => setIsModalOpen(false)}
          watchedDirs={projects.map(p => p.path)}
          onWatchChange={async () => {
            await fetchProjects()
            setIsModalOpen(false)
          }}
        />
      )}

      {isLogsOpen && (
        <LogsModal onClose={() => setIsLogsOpen(false)} />
      )}

      {vrLaunch?.selectedProject && <Suspense fallback={null}><HolocronVrModal project={vrLaunch.selectedProject} diagnostics={vrLaunch.diagnostics} onClose={() => setVrLaunch(null)} /></Suspense>}

      <WelcomeModal />
    </div>
  )
}
