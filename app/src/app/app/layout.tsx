import { Header } from '@/components/shared/Header';
import { AutoDisconnect } from '@/components/shared/AutoDisconnect';
import { ActiveRoleProvider } from '@/components/shared/WalletRoleIndicator';
import { NetworkAvailabilityNotice } from '@/components/shared/NetworkAvailabilityNotice';
import { DeployerWalletWarning } from '@/components/shared/DeployerWalletWarning';
import { VerificationReminder } from '@/components/kyb/VerificationReminder';
import { IconsCredit } from '@/components/shared/IconsCredit';
import { SignInProvider } from '@/components/nb/SignIn';
import { WalletFrame } from '@/components/shared/WalletFrame';
import { SiteFooter } from '@/components/site/SiteFooter';

export default function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <WalletFrame>
    <ActiveRoleProvider>
      <div className="nb-app">
        <SignInProvider>
          <AutoDisconnect />
          <Header />
          <VerificationReminder />
          <NetworkAvailabilityNotice />
          <DeployerWalletWarning />
          <main>{children}</main>
          <SiteFooter credit={<IconsCredit />} />
        </SignInProvider>
      </div>
    </ActiveRoleProvider>
    </WalletFrame>
  );
}
