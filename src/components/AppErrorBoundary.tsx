'use client'

import { Component, type ErrorInfo, type ReactNode } from 'react'

type Props = { children: ReactNode }
type State = { crashed: boolean }

/** Keeps the shell usable if a non-critical client effect throws. */
export default class AppErrorBoundary extends Component<Props, State> {
  state: State = { crashed: false }

  static getDerivedStateFromError(): State {
    return { crashed: true }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Lume client error', error, info.componentStack)
  }

  render() {
    if (this.state.crashed) {
      return (
        <div className="app-shell" style={{ padding: '2rem', textAlign: 'center' }}>
          <h1 style={{ fontFamily: 'Syne, sans-serif' }}>Lume</h1>
          <p>Algo falhou ao carregar neste navegador.</p>
          <button
            className="btn btn-primary"
            type="button"
            onClick={() => window.location.reload()}
          >
            Tentar de novo
          </button>
        </div>
      )
    }
    return this.props.children
  }
}
