import AppErrorBoundary from '../src/components/AppErrorBoundary'
import LumeApp from '../src/components/LumeApp'

export default function Page() {
  return (
    <AppErrorBoundary>
      <LumeApp />
    </AppErrorBoundary>
  )
}
