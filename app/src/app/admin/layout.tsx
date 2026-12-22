import { WalletFrame } from '@/components/shared/WalletFrame';

/** The console reads the wallet like the application does. Author: Anton Carlo Santoro */
export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return <WalletFrame>{children}</WalletFrame>;
}
