import { RecoverPage } from './components/RecoverPage'

/** Seed recovery, as one of the suite's tools. A scan in progress keeps running while another
 *  tab is looked at; the token cleaner that used to sit beside it is the Token tab now. */
export default function RecoverTool() {
  return (
    <main className="mx-auto flex w-full max-w-[1120px] flex-1 flex-col items-center px-4 pb-6 sm:px-8">
      <RecoverPage />
    </main>
  )
}
