import { useEffect, useRef } from 'react'
import { mountPlanner } from './planner/app.js'
import './planner/planner.css'

export default function App() {
  const root = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (root.current) return mountPlanner(root.current)
  }, [])

  return (
    <div id="mp-combined" ref={root}>
      <section className="combined-app" aria-label="À table" lang="fr-CA">
        <div className="combined-layout" />
        <div data-sync-status className="combined-sync" role="status" />
      </section>
    </div>
  )
}
