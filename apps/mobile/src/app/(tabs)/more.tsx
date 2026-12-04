import { router, type Href } from 'expo-router'
import { Text } from 'react-native'
import { Button, C, Card, Row, Screen } from '@/components/ui'
import { API_URL } from '@/lib/api'
import { useAuth } from '@/lib/auth'

export default function More() {
  const { can, session, logout } = useAuth()
  const links: { title: string; subtitle: string; href: Href; show: boolean }[] = [
    { title: 'Payments', subtitle: 'Money received, reversals and receipts', href: '/payments', show: can('payments.view') },
    { title: 'Add expense', subtitle: 'Repairs, bills, tax and other costs', href: '/expense-new', show: can('expenses.record') },
    { title: 'Properties', subtitle: 'Units and who is in them', href: '/properties', show: can('properties.view') },
    { title: 'Payment behaviour', subtitle: 'Reliability score for each tenant', href: '/analytics', show: can('analytics.view') },
  ]
  return (
    <Screen>
      <Card flush>
        {links
          .filter((l) => l.show)
          .map((l) => (
            <Row key={l.title} title={l.title} subtitle={l.subtitle} onPress={() => router.push(l.href)} right={<Text style={{ color: C.ink3, fontSize: 18 }}>›</Text>} />
          ))}
      </Card>
      <Card title="Account">
        <Text style={{ color: C.ink, fontWeight: '600' }}>{session?.user.name}</Text>
        <Text style={{ color: C.ink2, marginTop: 2 }}>{session?.user.email}</Text>
        <Text style={{ color: C.ink3, marginTop: 8, fontSize: 12 }}>Server: {API_URL.replace(/\/api\/v1$/, '')}</Text>
        <Text style={{ color: C.ink3, marginTop: 4, fontSize: 12 }}>Staff, settings, leases and reports are managed in the web app.</Text>
      </Card>
      <Button title="Sign out" variant="danger" onPress={() => void logout()} />
    </Screen>
  )
}
