import { loginSchema } from '@rental/shared'
import { Redirect } from 'expo-router'
import { useState } from 'react'
import { KeyboardAvoidingView, Platform, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Banner, Button, C, Field } from '@/components/ui'
import { API_URL, errorMessage } from '@/lib/api'
import { useAuth } from '@/lib/auth'

export default function Login() {
  const { status, login } = useAuth()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  if (status === 'signed-in') return <Redirect href="/" />

  const submit = async () => {
    const input = loginSchema.safeParse({ email, password, client: 'mobile' })
    if (!input.success) return setError(input.error.issues[0]?.message ?? 'Check your details')
    setBusy(true)
    setError(null)
    try {
      await login(input.data.email, input.data.password)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: C.brand }}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1, justifyContent: 'flex-end' }}>
        <View style={{ padding: 24, paddingBottom: 40 }}>
          <Text style={{ color: '#fff', fontSize: 18, fontWeight: '700' }}>Rent Register</Text>
          <Text style={{ color: '#fff', fontSize: 30, fontWeight: '700', marginTop: 24, lineHeight: 36 }}>Every rupee of rent, entered once.</Text>
        </View>
        <View style={{ backgroundColor: C.surface, borderTopLeftRadius: 16, borderTopRightRadius: 16, padding: 24, gap: 14 }}>
          <Text style={{ fontSize: 24, fontWeight: '700', color: C.ink }}>Sign in</Text>
          <Field label="Email" value={email} onChangeText={setEmail} autoCapitalize="none" autoComplete="email" keyboardType="email-address" textContentType="username" />
          <Field label="Password" value={password} onChangeText={setPassword} secureTextEntry autoComplete="password" textContentType="password" onSubmitEditing={() => void submit()} />
          {error ? <Banner text={error} /> : null}
          <Button title="Sign in" variant="primary" busy={busy} onPress={() => void submit()} />
          <Text style={{ fontSize: 12, color: C.ink3 }}>Server: {API_URL.replace(/\/api\/v1$/, '')}</Text>
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  )
}
