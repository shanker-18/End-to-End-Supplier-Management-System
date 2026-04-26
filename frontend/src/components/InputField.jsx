export default function InputField({ placeholder, value, onChange, type = 'text', disabled = false }) {
  return (
    <input
      type={type}
      style={{ padding: '8px', width: '250px' }}
      placeholder={placeholder}
      value={value}
      onChange={onChange}
      disabled={disabled}
    />
  );
}
