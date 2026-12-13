export async function chatCompletionText(response, label) {
  if (!response.ok) throw new Error(`${label} HTTP ${response.status}: ${(await response.text()).slice(0, 200)}`);
  const data = await response.json();
  return data.choices?.[0]?.message?.content ?? "";
}
